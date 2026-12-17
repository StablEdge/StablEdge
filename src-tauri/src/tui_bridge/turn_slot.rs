//! 一条对话同一时间只跑一轮：桥这边的占位。
//!
//! 宿主的流槽（`state.stream_abort`，按对话互斥）在 `agent_send_message` 里才登记，而桥在那之前
//! 已经写了用户消息、建了 stream id、回了 `turn.send` 的应答。两个终端窗口（或终端与专注 runner）
//! 同时往同一条对话发，后到的那一轮要等到登记流槽才被拒，留下一条没有回复的用户消息，
//! 还会多推一次「一轮结束」，让别的窗口以为前一轮已经完了。
//!
//! 所以桥在写库之前先占位：同一条对话已被本桥的某一轮占着，或宿主流槽里已有这条对话在跑
//! （图形版、手机、渠道起的），直接回 `TUI_BRIDGE_TURN_BUSY`，什么都不写。占位跟着
//! [`TurnSlot`] 走，一轮跑完（推 `turn_end` 之前）放掉。

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex, MutexGuard};

use super::protocol::{codes, BridgeError};
use super::text::{keys, localized};

static HELD: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

fn held() -> MutexGuard<'static, HashSet<String>> {
    HELD.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 一条对话的占位；放掉（drop）后别的连接才能在这条对话上起新的一轮。
#[derive(Debug)]
pub(super) struct TurnSlot {
    thread_id: String,
}

impl Drop for TurnSlot {
    fn drop(&mut self) {
        held().remove(&self.thread_id);
    }
}

/// 只看桥自己的占位：这条对话已被占着返回 `None`。
pub(super) fn try_hold(thread_id: &str) -> Option<TurnSlot> {
    held().insert(thread_id.to_owned()).then(|| TurnSlot {
        thread_id: thread_id.to_owned(),
    })
}

/// 这条对话正在别处跑一轮。
pub(super) fn busy_error() -> BridgeError {
    localized(codes::TURN_BUSY, keys::TURN_BUSY, &[])
}

/// 宿主流槽里这条对话有没有流在跑（不论谁发的）。
async fn streaming(thread_id: &str) -> bool {
    crate::host::app_state()
        .stream_abort
        .read()
        .await
        .active_streams()
        .iter()
        .any(|stream| stream.thread_id == thread_id)
}

/// 起一轮前占位：桥里已占着、或宿主流槽里已在跑，都回 `TUI_BRIDGE_TURN_BUSY`。
pub(super) async fn acquire(thread_id: &str) -> Result<TurnSlot, BridgeError> {
    let slot = try_hold(thread_id).ok_or_else(busy_error)?;
    if streaming(thread_id).await {
        // `slot` 在这里放掉。
        return Err(busy_error());
    }
    Ok(slot)
}

#[cfg(test)]
#[path = "turn_slot_tests.rs"]
mod tests;
