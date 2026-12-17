//! Agent 常驻终端的兜底回收：随对话 / 工作树结束一并收掉；停在提示符太久
//! 的空闲会话由后台清扫回收。
//!
//! 只动绑定了 `agent_thread_id` 的 Agent 会话，用户终端（含专注模式交给 agent
//! 写入的）一律不碰。注册表锁内只做摘除与同步判定（会话状态用 `try_lock`，
//! 不在锁内 await），发 kill 信号与 `finish_session_async` 的日志 flush 都放到锁外。

use super::*;
use crate::terminal::constants::{AGENT_IDLE_SWEEP_INTERVAL_SECS, AGENT_IDLE_TIMEOUT_SECS};
use std::sync::Weak;

/// 被回收的会话：已从注册表摘除，待锁外补写终态。
pub(super) struct Reclaimed {
    shared: Arc<SessionShared>,
    backend: Box<dyn TerminalBackend>,
}

impl TerminalSessionManager {
    /// 结束并移除绑定到 `thread_id` 的全部 Agent 会话，返回结束的个数。
    ///
    /// 调用方：子代理 / 对话工作树移除前（停在工作树里的 shell 会占住目录）、
    /// 对话删除与关闭。移除后不再占用 [`MAX_LIVE_SESSIONS`] 名额。
    pub async fn kill_agent_thread(&self, thread_id: &str) -> usize {
        let thread_id = thread_id.trim();
        if thread_id.is_empty() {
            return 0;
        }
        let reclaimed = {
            let mut sessions = self.sessions.lock().await;
            let ids: Vec<String> = sessions
                .iter()
                .filter(|(_, entry)| entry.agent_thread_id.as_deref() == Some(thread_id))
                .map(|(id, _)| id.clone())
                .collect();
            self.take_sessions(&mut sessions, &ids)
        };
        let count = reclaimed.len();
        finish_reclaimed(reclaimed).await;
        count
    }

    /// 回收在 `now` 时已空闲超过 `idle_after` 的 Agent 会话，返回回收的个数。
    pub(crate) async fn reclaim_idle_agent_sessions(
        &self,
        now: Instant,
        idle_after: Duration,
    ) -> usize {
        let reclaimed = {
            let mut sessions = self.sessions.lock().await;
            let ids: Vec<String> = idle_agent_sessions(&sessions)
                .into_iter()
                .filter(|(_, last)| now.saturating_duration_since(*last) >= idle_after)
                .map(|(id, _)| id)
                .collect();
            self.take_sessions(&mut sessions, &ids)
        };
        let count = reclaimed.len();
        if count > 0 {
            tracing::info!(count, "reclaimed idle agent terminals");
        }
        finish_reclaimed(reclaimed).await;
        count
    }

    /// 启动空闲回收后台任务；同一个 manager 只启一次，返回本次是否真的启动了。
    /// 任务只持 `Weak`，manager 释放后自行退出。
    pub fn start_idle_sweeper(self: &Arc<Self>) -> bool {
        if self.idle_sweeper_started.swap(true, Ordering::SeqCst) {
            return false;
        }
        crate::runtime::spawn_background(idle_sweep_loop(Arc::downgrade(self)));
        true
    }

    /// 满额时为新会话腾位：按最近活动从旧到新摘除停在提示符的 Agent 会话（不看空闲
    /// 阈值）。空闲会话不够腾出一个空位时一个也不动，交给调用方报上限错误。
    /// 持锁调用、不 await；返回值须在释放锁后交给 [`finish_reclaimed`]。
    pub(super) fn evict_idle_for_slot(
        &self,
        sessions: &mut HashMap<String, SessionEntry>,
    ) -> Vec<Reclaimed> {
        let excess = (sessions.len() + 1).saturating_sub(MAX_LIVE_SESSIONS);
        if excess == 0 {
            return Vec::new();
        }
        let mut idle = idle_agent_sessions(sessions);
        if idle.len() < excess {
            return Vec::new();
        }
        idle.sort_by_key(|(_, last)| *last);
        let ids: Vec<String> = idle.into_iter().take(excess).map(|(id, _)| id).collect();
        tracing::info!(
            count = ids.len(),
            "evicted idle agent terminals to make room"
        );
        self.take_sessions(sessions, &ids)
    }

    /// 从注册表摘除指定会话并撤销其写入授权（持锁调用，不 await）。
    fn take_sessions(
        &self,
        sessions: &mut HashMap<String, SessionEntry>,
        ids: &[String],
    ) -> Vec<Reclaimed> {
        ids.iter()
            .filter_map(|id| {
                let entry = sessions.remove(id)?;
                self.agent_grants.revoke_shell(id);
                Some(Reclaimed {
                    shared: entry.shared,
                    backend: entry.backend,
                })
            })
            .collect()
    }
}

/// 停在提示符的 Agent 会话及其最近活动时刻。用户终端、未绑 thread、识别不了命令结束
/// （CMD / 自定义 shell / SSH）的一律排除；状态锁正被占用说明有人在用，也跳过。
fn idle_agent_sessions(sessions: &HashMap<String, SessionEntry>) -> Vec<(String, Instant)> {
    sessions
        .iter()
        .filter(|(_, entry)| {
            entry.agent_thread_id.is_some()
                && entry.shared.owner == TerminalOwner::Agent
                && entry.shared.command_markers
        })
        .filter_map(|(id, entry)| {
            let state = entry.shared.state.try_lock().ok()?;
            state
                .idle_at_prompt()
                .then(|| (id.clone(), state.last_activity))
        })
        .collect()
}

async fn idle_sweep_loop(manager: Weak<TerminalSessionManager>) {
    let mut ticker = tokio::time::interval(Duration::from_secs(AGENT_IDLE_SWEEP_INTERVAL_SECS));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        let Some(manager) = manager.upgrade() else {
            return;
        };
        let idle_after = Duration::from_secs(AGENT_IDLE_TIMEOUT_SECS);
        manager
            .reclaim_idle_agent_sessions(Instant::now(), idle_after)
            .await;
    }
}

/// 锁外收尾：发 kill 信号并把状态置为 Killed，让仍持有 `SessionShared` 的
/// wait / 前端轮询立即看到已结束。
pub(super) async fn finish_reclaimed(reclaimed: Vec<Reclaimed>) {
    for item in reclaimed {
        item.backend.kill();
        finish_session_async(&item.shared, TerminalStatus::Killed, None).await;
    }
}

#[cfg(test)]
#[path = "reclaim_tests.rs"]
mod tests;
