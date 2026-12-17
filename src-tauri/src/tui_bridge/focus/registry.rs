//! 专注会话登记表：每条对话最多一个会话，进程内唯一一份。
//!
//! 锁是普通 `Mutex`，只在同步代码里短暂持有：截图、读终端、发轮次都在锁外做，取完数据再回来
//! 按 `thread_id` + `gen` 写回（会话在此期间被停掉又重开时，`gen` 不同就丢弃旧结果）。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, Weak};

use serde_json::{json, Value};
use tokio::sync::mpsc;

use super::entry::{WatchEntry, WatchKind};
use super::gate::Gate;
use super::keys;
use super::limits::{clip_chars, MAX_TERMINAL_LABEL_CHARS};
use super::self_pids::SelfExclusion;
use crate::commands::agent::request::{FocusTerminalRef, FocusTurnRequest};
use crate::tui_bridge::connection::Connection;

/// 公开 watch_id 的前缀（`w1`、`w2`…），与宿主盯梢的 uuid 分开：客户端只认这个。
const WATCH_ID_PREFIX: &str = "w";

static SESSIONS: LazyLock<Mutex<HashMap<String, FocusSession>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT_GEN: AtomicU64 = AtomicU64::new(1);

/// 发给会话循环的事件（需要异步处理的才走这里；变化与命中在监听里直接记进闸门）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum RunnerEvent {
    /// 宿主盯梢停了：`watch_id` 是公开 id，`reason` 是 `focus_watch_stopped` 的原因。
    Stopped { watch_id: String, reason: String },
}

pub(super) struct FocusSession {
    pub thread_id: String,
    pub gen: u64,
    /// 发起专注的连接：自动轮次的帧推给它，它断开专注就停。
    pub owner: Weak<Connection>,
    pub requirement: String,
    pub started_at_ms: u64,
    pub watches: Vec<WatchEntry>,
    /// 终端版自己的窗口与进程（窗口候选排除、显示器蒙版用）。
    pub self_exclusion: Arc<SelfExclusion>,
    pub gate: Gate,
    next_seq: u64,
    pub events: mpsc::UnboundedSender<RunnerEvent>,
}

impl FocusSession {
    pub fn new(
        thread_id: String,
        owner: Weak<Connection>,
        requirement: String,
        started_at_ms: u64,
        self_exclusion: Arc<SelfExclusion>,
        events: mpsc::UnboundedSender<RunnerEvent>,
    ) -> Self {
        Self {
            thread_id,
            gen: NEXT_GEN.fetch_add(1, Ordering::Relaxed),
            owner,
            requirement,
            started_at_ms,
            watches: Vec::new(),
            self_exclusion,
            gate: Gate::default(),
            next_seq: 1,
            events,
        }
    }

    pub fn next_watch_id(&mut self) -> String {
        let id = format!("{WATCH_ID_PREFIX}{}", self.next_seq);
        self.next_seq += 1;
        id
    }

    pub fn watch_mut(&mut self, watch_id: &str) -> Option<&mut WatchEntry> {
        self.watches.iter_mut().find(|w| w.watch_id == watch_id)
    }

    /// 还在盯的终端、视觉目标各几个（丢失的不占名额）。
    pub fn live_counts(&self) -> (usize, usize) {
        let live: Vec<&WatchEntry> = self.watches.iter().filter(|w| w.is_live()).collect();
        let terminals = live
            .iter()
            .filter(|w| w.kind == WatchKind::Terminal)
            .count();
        (terminals, live.len() - terminals)
    }

    /// 全部宿主盯梢 id（停会话时逐个叫停）。
    pub fn host_ids(&self) -> Vec<String> {
        self.watches
            .iter()
            .filter_map(|w| w.host_watch_id.clone())
            .collect()
    }

    pub fn status_json(&self, now: u64) -> Value {
        json!({
            "thread_id": self.thread_id,
            "active": true,
            "started_at_ms": self.started_at_ms,
            "requirement": self.requirement,
            "watches": self.watches.iter().map(WatchEntry::json).collect::<Vec<_>>(),
            "turns_this_hour": self.gate.turns_this_hour(now),
            "rate_limited_until_ms": self.gate.rate_limited_until(),
        })
    }

    /// 这一轮的 focus head：工作要求 + 还在盯的终端（终端版不开「允许执行」，一律只读）。
    pub fn focus_head(&self) -> FocusTurnRequest {
        let terminals = self
            .watches
            .iter()
            .filter(|w| w.is_live())
            .filter_map(|w| {
                w.shell_id.as_ref().map(|shell_id| FocusTerminalRef {
                    shell_id: shell_id.clone(),
                    label: clip_chars(&w.label, MAX_TERMINAL_LABEL_CHARS),
                    writable: false,
                })
            })
            .collect();
        FocusTurnRequest {
            system_prompt: self.requirement.clone(),
            terminals,
            // 终端版没有远程投送。
            remote: false,
        }
    }
}

/// 没有会话时 `focus.status` 回的形状。
pub(super) fn inactive_status(thread_id: &str) -> Value {
    json!({
        "thread_id": thread_id,
        "active": false,
        "started_at_ms": null,
        "requirement": "",
        "watches": [],
        "turns_this_hour": 0,
        "rate_limited_until_ms": null,
    })
}

/// 能不能开始专注：这条对话已经在专注、或图形版在盯，都不行（返回文案键）。纯函数。
pub(super) fn start_block(thread_active: bool, gui_watching: bool) -> Option<&'static str> {
    if thread_active {
        Some(keys::THREAD_ACTIVE)
    } else if gui_watching {
        Some(keys::GUI_ACTIVE)
    } else {
        None
    }
}

pub(super) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

fn sessions() -> MutexGuard<'static, HashMap<String, FocusSession>> {
    SESSIONS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(super) fn any_active() -> bool {
    !sessions().is_empty()
}

pub(super) fn is_active(thread_id: &str) -> bool {
    sessions().contains_key(thread_id)
}

/// 登记新会话；这条对话已有会话时原样还回来（`Err`，装箱免得错误类型太大）。
pub(super) fn insert(session: FocusSession) -> Result<(), Box<FocusSession>> {
    let mut all = sessions();
    if all.contains_key(&session.thread_id) {
        return Err(Box::new(session));
    }
    all.insert(session.thread_id.clone(), session);
    Ok(())
}

pub(super) fn remove(thread_id: &str) -> Option<FocusSession> {
    sessions().remove(thread_id)
}

pub(super) fn with_session<R>(
    thread_id: &str,
    f: impl FnOnce(&mut FocusSession) -> R,
) -> Option<R> {
    sessions().get_mut(thread_id).map(f)
}

/// 同 [`with_session`]，但只认这一代会话。
pub(super) fn with_session_gen<R>(
    thread_id: &str,
    gen: u64,
    f: impl FnOnce(&mut FocusSession) -> R,
) -> Option<R> {
    sessions()
        .get_mut(thread_id)
        .filter(|session| session.gen == gen)
        .map(f)
}

/// 按宿主盯梢 id 找到会话与目标下标（事件路由用）。
pub(super) fn with_host_watch<R>(
    host_watch_id: &str,
    f: impl FnOnce(&mut FocusSession, usize) -> R,
) -> Option<R> {
    let mut all = sessions();
    for session in all.values_mut() {
        let found = session
            .watches
            .iter()
            .position(|w| w.host_watch_id.as_deref() == Some(host_watch_id));
        if let Some(index) = found {
            return Some(f(session, index));
        }
    }
    None
}

/// 这条连接发起的会话（断开时停掉）。
pub(super) fn threads_owned_by(conn: &Arc<Connection>) -> Vec<String> {
    let ptr = Arc::as_ptr(conn);
    sessions()
        .values()
        .filter(|session| std::ptr::eq(session.owner.as_ptr(), ptr))
        .map(|session| session.thread_id.clone())
        .collect()
}

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;
