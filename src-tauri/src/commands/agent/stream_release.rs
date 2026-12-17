//! 流槽注销与 `agent_thread_idle` 广播。
//!
//! 前端收到终止帧就认为对话空闲了，可宿主的流槽要等 `agent_send_message` 收尾后才注销，
//! 这段窗口里再发会被 `AGENT_THREAD_STREAM_ACTIVE` 拒掉。被拒的发送方原来只能按固定间隔
//! 轮询；现在宿主在**确实注销了本轮 session** 之后广播一次 `agent_thread_idle`，发送方收到
//! 就立即重投，轮询只作兜底。
//!
//! 正常收尾（`stream.rs`）、发流前的早退分支与 [`StreamGuard`] 的 Drop 兜底都走
//! [`release_and_announce`]：同一 session 只会被注销一次，所以同一轮最多广播一次；
//! 槽位已被新 session 占住（`remove_if_session` 返回 false）时不发。

use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;

use crate::ipc::constants::thread_events;
use crate::ipc::payloads::ThreadIdlePayload;
use crate::state::StreamRegistry;

use super::interrupt::now_ms;

/// 流槽注销后的广播出口。生产里是 `crate::host::emit`，单测里换成记录器。
pub(super) type IdleAnnouncer = Arc<dyn Fn(ThreadIdlePayload) + Send + Sync>;

type Registry = tokio::sync::RwLock<StreamRegistry>;

/// 进程内最近一次发出的 `released_at_ms`，保证严格递增（系统时钟回拨或同一毫秒内多次注销时
/// 也不重复），前端拿它去重、判断事件是否晚于自己开始等待。
static LAST_RELEASED_AT_MS: AtomicI64 = AtomicI64::new(0);

fn next_released_at_ms() -> i64 {
    let now = now_ms();
    let step = |prev: i64| Some(now.max(prev.saturating_add(1)));
    let prev = LAST_RELEASED_AT_MS
        .fetch_update(Ordering::SeqCst, Ordering::SeqCst, step)
        .unwrap_or_else(|prev| prev);
    now.max(prev.saturating_add(1))
}

/// 经宿主上下文全窗口广播（含宿主内订阅方）；发送失败只记 warn（事件是加速手段，前端还有轮询兜底）。
///
/// 接收范围由 capability 约束：当前 `capabilities/default.json` 的 `core:default` 也覆盖插件窗口，
/// 它们有 event listen 权限，收窄交给桌面端 capability 改造。不用 `emit_filter` / `emit_to`：
/// tauri 2.10.3 的 `match_any_or_filter` 判的是 listener 注册时的 target 而非接收窗口，按 Any
/// 注册的 listener 一律放行。payload 只有 thread_id 与时间戳、不含正文，暴露面不超过 `agent_stream` 等全窗口广播。
pub(super) fn app_idle_announcer() -> IdleAnnouncer {
    Arc::new(|payload: ThreadIdlePayload| {
        if let Err(error) = crate::host::emit(thread_events::AGENT_THREAD_IDLE, &payload) {
            tracing::warn!(
                thread_id = %payload.thread_id,
                "emit agent_thread_idle failed: {error}"
            );
        }
    })
}

/// 注销 `thread_id` 上属于 `session_id` 的流槽；确实注销了才广播 `agent_thread_idle`。
///
/// 写锁在广播前就已释放：监听方收到事件后立刻查活动流表，一定看不到这条对话。
pub(super) async fn release_and_announce(
    registry: &Registry,
    thread_id: &str,
    session_id: u64,
    announce: &IdleAnnouncer,
) -> bool {
    let released = registry
        .write()
        .await
        .remove_if_session(thread_id, session_id);
    if released {
        announce(ThreadIdlePayload {
            thread_id: thread_id.to_string(),
            released_at_ms: next_released_at_ms(),
        });
    }
    released
}

/// `agent_send_message` 没走到正常收尾（future 被丢弃、panic 等）时的兜底注销。
pub(super) struct StreamGuard {
    handle: Arc<Registry>,
    completed: AtomicBool,
    session_id: u64,
    thread_key: String,
    completion_tx: tokio::sync::watch::Sender<bool>,
    announce: IdleAnnouncer,
}

impl StreamGuard {
    pub(super) fn new(
        handle: Arc<Registry>,
        session_id: u64,
        thread_key: String,
        completion_tx: tokio::sync::watch::Sender<bool>,
        announce: IdleAnnouncer,
    ) -> Self {
        Self {
            handle,
            completed: AtomicBool::new(false),
            session_id,
            thread_key,
            completion_tx,
            announce,
        }
    }

    pub(super) fn complete(&self) {
        self.completed.store(true, Ordering::SeqCst);
    }
}

impl Drop for StreamGuard {
    fn drop(&mut self) {
        if self.completed.load(Ordering::SeqCst) {
            return;
        }
        let handle = self.handle.clone();
        let session_id = self.session_id;
        let thread_key = self.thread_key.clone();
        let completion_tx = self.completion_tx.clone();
        let announce = self.announce.clone();
        crate::runtime::spawn_background(async move {
            release_and_announce(&handle, &thread_key, session_id, &announce).await;
            let _ = completion_tx.send(true);
        });
    }
}

#[cfg(test)]
#[path = "stream_release_tests.rs"]
mod tests;
