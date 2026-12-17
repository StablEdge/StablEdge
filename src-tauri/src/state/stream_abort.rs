//! Host 权威 agent 流注册表与会话计数。
//!
//! 包含 [`StreamAbortSlot`]（abort 通道 + cancel 上下文）与
//! [`next_stream_session_id`]（递增会话标识）。`AppState::stream_abort` 以
//! `thread_id` 为权威键，并维护 `stream_id` 反向索引；`session_id` 用于清理时
//! 判断"是不是自己注册的那一条"，避免旧 task 清掉后来者。

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use super::stream_liveness::StreamLiveness;

const MAX_CANCEL_TOMBSTONES: usize = 1024;

/// 全局递增的 agent 流会话标识。
///
/// 每次 [`crate::commands::agent::agent_send_message`] 进入都通过
/// [`next_stream_session_id`] 取一个唯一 id，写入 [`crate::state::AppState::stream_abort`]
/// 的 [`StreamAbortSlot`]。`agent_abort_stream` / 同步清理 / Drop 兜底读
/// slot 时按 `session_id` 比对来精确判定是否是"自己装进去的那一条"，避免清
/// 掉后来者的 tx。
///
/// 用 [`AtomicU64`] 而不是 UUID：本号只需要进程内单调，不需要跨进程或
/// 持久化语义；`fetch_add(Relaxed)` 单点开销最低，且与 P3 周期内
/// `agent_send_message` 的并发量级（最多个位数）远不相接 saturation。
static STREAM_SESSION_COUNTER: AtomicU64 = AtomicU64::new(1);

/// 取下一个 agent 流会话 id。
pub fn next_stream_session_id() -> u64 {
    STREAM_SESSION_COUNTER.fetch_add(1, Ordering::Relaxed)
}

/// agent 流 abort 通道槽位（多流表 `AppState::stream_abort` 的值）。
///
/// 见 `AppState::stream_abort` 字段注释；`session_id` 由
/// [`next_stream_session_id`] 在每次 `agent_send_message` 进入时生成，
/// 同一 `thread_id` 条目释放时按此 id 比对，确保不会误清后来者装进来的 tx。
///
/// `generation` / `thread_id` / `stream_id` 是 Host 直接通知
/// sidecar cancel 所需的最小上下文（`generation` 是发流时那一代 sidecar，换代后通知不会错发）。它们放进 slot 后，`agent_abort_stream`
/// 可直接补发 `/agent/cancel`；`completion_rx` 用于确认 send task 已完成最终清理。
#[derive(Clone)]
pub struct StreamAbortSlot {
    pub session_id: u64,
    pub tx: tokio::sync::watch::Sender<bool>,
    pub completion_rx: tokio::sync::watch::Receiver<bool>,
    pub generation: u64,
    pub thread_id: String,
    pub stream_id: String,
    pub assistant_turn_id: String,
    pub status: ActiveStreamStatus,
    /// 读循环写、撞槽判活读（`stream_liveness`，Q-286-3）。
    pub liveness: Arc<StreamLiveness>,
}

impl std::fmt::Debug for StreamAbortSlot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StreamAbortSlot")
            .field("session_id", &self.session_id)
            .field("tx", &self.tx)
            .field("generation", &self.generation)
            .field("thread_id", &self.thread_id)
            .field("stream_id", &self.stream_id)
            .field("assistant_turn_id", &self.assistant_turn_id)
            .field("status", &self.status)
            .finish()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ActiveStreamStatus {
    Streaming,
    Cancelling,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, specta::Type)]
pub struct ActiveStreamView {
    pub thread_id: String,
    pub stream_id: String,
    pub assistant_turn_id: String,
    pub status: ActiveStreamStatus,
}

#[derive(Debug, PartialEq, Eq)]
pub enum RegisterStreamResult {
    Registered,
    CancelledBeforeRegistration,
    ThreadBusy(ActiveStreamView),
}

/// 按 `thread_id` 权威互斥的进程内注册表。
///
/// `by_stream` 仅是取消命令的反向索引；是否可发起新流只由 `by_thread` 判定。
/// `cancel_tombstones` 关闭 Stop 早于 slot 注册的窗口，并在注册时一次性消费。
#[derive(Default)]
pub struct StreamRegistry {
    by_thread: HashMap<String, StreamAbortSlot>,
    by_stream: HashMap<String, String>,
    cancel_tombstones: HashSet<String>,
}

impl StreamRegistry {
    pub fn register(&mut self, slot: StreamAbortSlot) -> RegisterStreamResult {
        if self.cancel_tombstones.remove(&slot.stream_id) {
            return RegisterStreamResult::CancelledBeforeRegistration;
        }
        if let Some(active) = self.by_thread.get(&slot.thread_id) {
            return RegisterStreamResult::ThreadBusy(active.view());
        }
        self.by_stream
            .insert(slot.stream_id.clone(), slot.thread_id.clone());
        self.by_thread.insert(slot.thread_id.clone(), slot);
        RegisterStreamResult::Registered
    }

    pub fn cancel_by_stream(&mut self, stream_id: &str) -> Option<StreamAbortSlot> {
        let Some(thread_id) = self.by_stream.get(stream_id).cloned() else {
            // 调用方只会传自己生成的 stream id；上限是防御异常调用导致进程内
            // tombstone 无界增长。清空后当前请求仍会立即重新写入自己的 tombstone。
            if self.cancel_tombstones.len() >= MAX_CANCEL_TOMBSTONES {
                self.cancel_tombstones.clear();
            }
            self.cancel_tombstones.insert(stream_id.to_string());
            return None;
        };
        let slot = self.by_thread.get_mut(&thread_id)?;
        slot.status = ActiveStreamStatus::Cancelling;
        Some(slot.clone())
    }

    pub fn cancel_all(&mut self) -> Vec<StreamAbortSlot> {
        self.by_thread
            .values_mut()
            .map(|slot| {
                slot.status = ActiveStreamStatus::Cancelling;
                slot.clone()
            })
            .collect()
    }

    pub fn remove_if_session(&mut self, thread_id: &str, session_id: u64) -> bool {
        if self.by_thread.get(thread_id).map(|slot| slot.session_id) != Some(session_id) {
            return false;
        }
        if let Some(slot) = self.by_thread.remove(thread_id) {
            self.by_stream.remove(&slot.stream_id);
        }
        true
    }

    /// 该对话当前占槽的完整槽位（撞槽判活用）。
    pub fn slot_of(&self, thread_id: &str) -> Option<StreamAbortSlot> {
        self.by_thread.get(thread_id).cloned()
    }

    pub fn active_streams(&self) -> Vec<ActiveStreamView> {
        let mut streams: Vec<_> = self.by_thread.values().map(StreamAbortSlot::view).collect();
        streams.sort_by(|a, b| a.thread_id.cmp(&b.thread_id));
        streams
    }

    #[cfg(test)]
    pub fn has_cancel_tombstone(&self, stream_id: &str) -> bool {
        self.cancel_tombstones.contains(stream_id)
    }
}

impl StreamAbortSlot {
    pub fn view(&self) -> ActiveStreamView {
        ActiveStreamView {
            thread_id: self.thread_id.clone(),
            stream_id: self.stream_id.clone(),
            assistant_turn_id: self.assistant_turn_id.clone(),
            status: self.status,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slot(thread: &str, stream: &str) -> (StreamAbortSlot, tokio::sync::watch::Receiver<bool>) {
        let (tx, rx) = tokio::sync::watch::channel(false);
        let (_completion_tx, completion_rx) = tokio::sync::watch::channel(false);
        (
            StreamAbortSlot {
                session_id: 1,
                tx,
                completion_rx,
                generation: 1,
                thread_id: thread.to_string(),
                stream_id: stream.to_string(),
                assistant_turn_id: "turn".to_string(),
                status: ActiveStreamStatus::Streaming,
                liveness: Default::default(),
            },
            rx,
        )
    }

    /// 凭据上下文一变（登出 / 切账号 / 切企业）就必须把在跑的流全部带停。
    ///
    /// 漏掉任何一条的后果不是"它失败了"，而是它可能带着旧上下文再跑一轮——那一轮
    /// 的产出会被记到另一个身份或另一家公司名下。
    #[test]
    fn cancel_all_returns_every_active_stream_marked_cancelling() {
        let mut registry = StreamRegistry::default();
        let (a, _a_rx) = slot("thread-a", "stream-a");
        let (b, _b_rx) = slot("thread-b", "stream-b");
        assert!(matches!(
            registry.register(a),
            RegisterStreamResult::Registered
        ));
        assert!(matches!(
            registry.register(b),
            RegisterStreamResult::Registered
        ));

        let cancelled = registry.cancel_all();

        let mut threads: Vec<_> = cancelled.iter().map(|s| s.thread_id.clone()).collect();
        threads.sort();
        assert_eq!(threads, vec!["thread-a", "thread-b"]);
        assert!(cancelled
            .iter()
            .all(|s| s.status == ActiveStreamStatus::Cancelling));
        // 登记项由每条流自己的 RAII 守卫按 session 移除；这里只翻状态，避免把一条
        // 刚被新请求接管的 thread 误删。
        assert!(registry
            .active_streams()
            .iter()
            .all(|s| s.status == ActiveStreamStatus::Cancelling));
    }

    #[test]
    fn cancel_all_on_an_idle_registry_is_a_no_op() {
        assert!(StreamRegistry::default().cancel_all().is_empty());
    }

    #[test]
    fn stream_abort_slot_debug_shows_identity_fields() {
        let (tx, _rx) = tokio::sync::watch::channel(false);
        let (_completion_tx, completion_rx) = tokio::sync::watch::channel(false);
        let slot = StreamAbortSlot {
            session_id: 7,
            tx,
            completion_rx,
            generation: 18765,
            thread_id: "thread-1".to_string(),
            stream_id: "stream-1".to_string(),
            assistant_turn_id: "turn-1".to_string(),
            status: ActiveStreamStatus::Streaming,
            liveness: Default::default(),
        };

        let formatted = format!("{slot:?}");

        assert!(formatted.contains("generation: 18765"));
        assert!(formatted.contains("stream-1"));
    }
}
