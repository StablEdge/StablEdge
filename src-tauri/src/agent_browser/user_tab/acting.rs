//! Agent 操作用户标签的「租约」簿记（指示条状态的宿主真相源）。
//!
//! 一个用户标签同一时刻最多一条租约：agent 第一次写它时开始（`started`），之后每次写
//! 记一步（`step`），本轮结束（`ended: done/error`）、用户点停止（`ended: stopped`）或用户
//! 在页面里点击 / 按键（`ended: took_over`）时结束。停止与接手会把标签**锁住**：本轮后续
//! 写动作分别返回 `AGENT_STOPPED_BY_USER` / `USER_TOOK_OVER`，直到新一轮开始才解除。
//!
//! 本文件只放纯逻辑（[`ActingBook`] 返回要发的事件），事件发送见 [`super::events`]，
//! 输入监听见 [`super::input_watch`]。
//!
//! 轮次键：宿主 `agent_send_message` 的 `thread_id`。子代理的浏览器 scope 是
//! `subagent-*`，它只会在某个父轮次内运行，所以任一新轮开始 / 结束时一并处理子代理租约。

use super::codes::{coded, AGENT_STOPPED_BY_USER, PAGE_CHANGED, USER_TOOK_OVER};
use crate::agent_browser::AgentBrowserError;
use std::collections::HashMap;

/// 子代理浏览器 scope 前缀（与 sidecar `SUBAGENT_THREAD_PREFIX` 一致）。
pub const SUBAGENT_THREAD_PREFIX: &str = "subagent-";

/// 结束原因（wire 值见 [`EndReason::wire`]）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndReason {
    Done,
    Error,
    Stopped,
    TookOver,
}

impl EndReason {
    pub fn wire(self) -> &'static str {
        match self {
            EndReason::Done => "done",
            EndReason::Error => "error",
            EndReason::Stopped => "stopped",
            EndReason::TookOver => "took_over",
        }
    }
}

/// 租约锁定状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Lock {
    /// 正在操作。
    Acting,
    Stopped,
    TookOver,
}

#[derive(Debug, Clone)]
struct Lease {
    thread_id: String,
    lock: Lock,
    /// agent 上次写完后页面所在 URL；`None` 表示还不知道（不比较）。
    last_known_url: Option<String>,
}

/// 簿记产生的、需要发给前端的事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActingEvent {
    Started {
        tab_id: String,
        thread_id: String,
    },
    Step {
        tab_id: String,
        thread_id: String,
        step: &'static str,
    },
    Ended {
        tab_id: String,
        thread_id: String,
        reason: EndReason,
    },
}

/// tab → 租约。
#[derive(Debug, Default)]
pub struct ActingBook {
    leases: HashMap<String, Lease>,
}

fn turn_covers(turn_thread: &str, lease_thread: &str) -> bool {
    lease_thread == turn_thread || lease_thread.starts_with(SUBAGENT_THREAD_PREFIX)
}

fn page_changed() -> AgentBrowserError {
    AgentBrowserError::Validation(coded(
        PAGE_CHANGED,
        "页面已经变了（用户导航或上一步操作跳转），请先 text / screenshot(target=\"user\") 读取确认，再继续操作",
    ))
}

impl ActingBook {
    /// 写动作前检查，顺序：停止 → 接手 → 页面变化。页面变化时把已知 URL 更新为当前值，
    /// agent 读过页面后再写即可放行。
    pub fn check_before_write(
        &mut self,
        tab_id: &str,
        current_url: &str,
    ) -> Result<(), AgentBrowserError> {
        let Some(lease) = self.leases.get_mut(tab_id) else {
            return Ok(());
        };
        match lease.lock {
            Lock::Stopped => Err(AgentBrowserError::Validation(coded(
                AGENT_STOPPED_BY_USER,
                "用户点了停止，本轮不要再操作这个页面；请停下并询问用户下一步",
            ))),
            Lock::TookOver => Err(AgentBrowserError::Validation(coded(
                USER_TOOK_OVER,
                "用户已在页面里接手操作，本轮不要再操作这个页面；请停下并询问用户",
            ))),
            Lock::Acting => match &lease.last_known_url {
                Some(known) if known != current_url => {
                    lease.last_known_url = Some(current_url.to_string());
                    Err(page_changed())
                }
                _ => Ok(()),
            },
        }
    }

    /// 记一步写动作：没有租约时先开租约（返回 `Started` + `Step`）。
    pub fn step(&mut self, tab_id: &str, thread_id: &str, step: &'static str) -> Vec<ActingEvent> {
        let mut out = Vec::new();
        let lease = self.leases.entry(tab_id.to_string()).or_insert_with(|| {
            out.push(ActingEvent::Started {
                tab_id: tab_id.to_string(),
                thread_id: thread_id.to_string(),
            });
            Lease {
                thread_id: thread_id.to_string(),
                lock: Lock::Acting,
                last_known_url: None,
            }
        });
        lease.thread_id = thread_id.to_string();
        out.push(ActingEvent::Step {
            tab_id: tab_id.to_string(),
            thread_id: thread_id.to_string(),
            step,
        });
        out
    }

    /// 写完后记下页面 URL，供下一次 [`Self::check_before_write`] 比较。
    pub fn note_url(&mut self, tab_id: &str, url: &str) {
        if let Some(lease) = self.leases.get_mut(tab_id) {
            lease.last_known_url = Some(url.to_string());
        }
    }

    /// agent 读过页面：更新已知 URL（读后再写不算页面变化）。
    pub fn note_read(&mut self, tab_id: &str, url: &str) {
        self.note_url(tab_id, url);
    }

    fn lock(&mut self, tab_id: &str, lock: Lock, reason: EndReason) -> Vec<ActingEvent> {
        match self.leases.get_mut(tab_id) {
            Some(lease) if lease.lock == Lock::Acting => {
                lease.lock = lock;
                vec![ActingEvent::Ended {
                    tab_id: tab_id.to_string(),
                    thread_id: lease.thread_id.clone(),
                    reason,
                }]
            }
            _ => Vec::new(),
        }
    }

    /// 用户点「停止」。没有进行中的租约时无事发生。
    pub fn stop(&mut self, tab_id: &str) -> Vec<ActingEvent> {
        self.lock(tab_id, Lock::Stopped, EndReason::Stopped)
    }

    /// 用户在页面里点击 / 按键。
    pub fn took_over(&mut self, tab_id: &str) -> Vec<ActingEvent> {
        self.lock(tab_id, Lock::TookOver, EndReason::TookOver)
    }

    /// 本轮结束：进行中的租约发 `ended(done|error)` 并移除；已锁住的保留到下一轮开始。
    pub fn end_turn(&mut self, thread_id: &str, reason: EndReason) -> Vec<ActingEvent> {
        let ending: Vec<String> = self
            .leases
            .iter()
            .filter(|(_, l)| l.lock == Lock::Acting && turn_covers(thread_id, &l.thread_id))
            .map(|(tab, _)| tab.clone())
            .collect();
        ending
            .into_iter()
            .filter_map(|tab| {
                self.leases.remove(&tab).map(|l| ActingEvent::Ended {
                    tab_id: tab,
                    thread_id: l.thread_id,
                    reason,
                })
            })
            .collect()
    }

    /// 新一轮开始：解除本会话（及子代理）的停止 / 接手锁。
    pub fn start_turn(&mut self, thread_id: &str) {
        self.leases
            .retain(|_, l| l.lock == Lock::Acting || !turn_covers(thread_id, &l.thread_id));
    }

    /// 需要监听用户输入的标签（进行中的租约）。
    pub fn acting_tabs(&self) -> Vec<String> {
        self.leases
            .iter()
            .filter(|(_, l)| l.lock == Lock::Acting)
            .map(|(t, _)| t.clone())
            .collect()
    }
}

#[cfg(test)]
#[path = "acting_tests.rs"]
mod tests;
