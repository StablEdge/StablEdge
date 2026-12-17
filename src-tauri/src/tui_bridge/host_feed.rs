//! 桥收宿主事件的唯一入口（方案 C 第 1b 步）：经 [`crate::host::subscribe`] 订阅，
//! 不再经 tauri `listen` / `listen_any`。
//!
//! 订阅是有界广播：订阅方落后时中间的事件丢掉、收到一次 `Lagged`。丢了就记 warn，
//! 再由调用方补一次「整体重拉」（对话列表、手机状态、这条对话的消息），终端据此自己重拉。
//!
//! - [`forward`]：长期转发（对话改动、手机状态、配对事件、盯梢事件），起一个后台任务跑 [`pump`]；
//! - [`next_frame`] / [`drain_frames`]：一轮里按 stream id 挑出这一轮的 `agent_stream` 帧。

use serde_json::Value;

use super::thread_sync::{self, kinds};
use super::LOG_TARGET;
use crate::commands::agent::constants::sse::STREAM_ID_FIELD;
use crate::host::events::{HostRecvError, HostSubscription};
use crate::ipc::constants::events::AGENT_STREAM;

/// 订阅 `event`，在后台把每条负载交给 `on_event`；落后丢事件时记 warn 并调 `on_lag`（参数是丢了几条）。
/// 订阅在调用方线程上同步建好，返回之后发出的事件都收得到。
pub(super) fn forward<E, L>(event: &'static str, on_event: E, on_lag: L)
where
    E: FnMut(Value) + Send + 'static,
    L: FnMut(u64) + Send + 'static,
{
    let subscription = crate::host::subscribe(event);
    crate::runtime::spawn_background(pump(subscription, event, on_event, on_lag));
}

/// [`forward`] 的本体：收到订阅关闭为止。
pub(super) async fn pump<E, L>(
    mut subscription: HostSubscription,
    event: &'static str,
    mut on_event: E,
    mut on_lag: L,
) where
    E: FnMut(Value),
    L: FnMut(u64),
{
    loop {
        match subscription.recv().await {
            Ok(payload) => on_event(payload),
            Err(HostRecvError::Lagged { skipped }) => {
                log_lag(event, skipped);
                on_lag(skipped);
            }
            Err(HostRecvError::Closed) => break,
        }
    }
}

/// 订阅方落后、丢了 `skipped` 条事件。
pub(super) fn log_lag(event: &str, skipped: u64) {
    tracing::warn!(target: LOG_TARGET, event, skipped, "host events lagged; resyncing");
}

/// 帧是不是属于 `stream_id` 这条流。
fn of_stream(frame: &Value, stream_id: &str) -> bool {
    frame.get(STREAM_ID_FIELD).and_then(Value::as_str) == Some(stream_id)
}

/// 一轮的帧丢了：记 warn，并让终端重拉这条对话的消息（落库的整轮以宿主为准）。
fn frames_lagged(thread_id: &str, skipped: u64) {
    log_lag(AGENT_STREAM, skipped);
    thread_sync::notify(Some(thread_id), kinds::MESSAGES);
}

/// 等下一条属于 `stream_id` 的帧；订阅关闭时返回 `None`。可以放进 `select!`：
/// 收到帧到返回之间没有等待点，被取消不会丢帧。
pub(super) async fn next_frame(
    subscription: &mut HostSubscription,
    stream_id: &str,
    thread_id: &str,
) -> Option<Value> {
    loop {
        match subscription.recv().await {
            Ok(frame) if of_stream(&frame, stream_id) => return Some(frame),
            Ok(_) => {}
            Err(HostRecvError::Lagged { skipped }) => frames_lagged(thread_id, skipped),
            Err(HostRecvError::Closed) => return None,
        }
    }
}

/// 不等待地取走已经到了的、属于 `stream_id` 的帧（一轮结束后收尾用）。
pub(super) fn drain_frames(
    subscription: &mut HostSubscription,
    stream_id: &str,
    thread_id: &str,
) -> Vec<Value> {
    let mut frames = Vec::new();
    loop {
        match subscription.try_recv() {
            Ok(Some(frame)) => {
                if of_stream(&frame, stream_id) {
                    frames.push(frame);
                }
            }
            Ok(None) | Err(HostRecvError::Closed) => return frames,
            Err(HostRecvError::Lagged { skipped }) => frames_lagged(thread_id, skipped),
        }
    }
}

#[cfg(test)]
#[path = "host_feed_tests.rs"]
mod tests;
