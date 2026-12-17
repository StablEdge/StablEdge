//! 跨对话消息的收件投递：`peer_inbox_claim` / `peer_inbox_settle` / `peer_inbox_pending`。
//!
//! 与后台子代理唤醒同一套租约语义：认领后前端用 `systemOrigin="peer_message"` 发出一轮，
//! 用户段落盘后 settle(delivered=true)；发不出去 settle(false) 释放，消息不会丢。业务在
//! [`crate::peer::inbox`]，这里只做薄入口。设计见 `docs/mode/Agent跨对话通信方案.md` §4。

use tauri::{State, Window};

use crate::commands::error::{CommandResult, SerializableError};
use crate::peer::service::PeerError;
use crate::peer::{inbox, PeerInboxClaim};
use crate::state::AppState;

fn command_err(error: PeerError) -> SerializableError {
    if error.retryable() {
        SerializableError::retryable(error.code, error.message)
    } else {
        SerializableError::new(error.code, error.message)
    }
}

async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, PeerError> + Send + 'static,
) -> CommandResult<T> {
    tokio::task::spawn_blocking(job)
        .await
        .map_err(|error| {
            SerializableError::internal(crate::peer::types::codes::STORE_FAILED, error)
        })?
        .map_err(command_err)
}

/// 认领 `thread_id` 待投递的消息。不归调用窗口投递、或没有可认领的消息时返回 `null`。
/// `content` 是发给模型的正文（作为 `system_origin="peer_message"` 的消息发送），
/// `messages` 用于写用户段 `metadata.peerMessages` 与气泡。
// 收 `Window` 而非 `WebviewWindow`：主窗口挂着浏览器标签子 webview 时后者注入失败，
// 来信会一直认领不上；投递归属只看窗口 label。
#[tauri::command]
#[specta::specta]
pub async fn peer_inbox_claim(
    window: Window,
    state: State<'_, AppState>,
    thread_id: String,
) -> CommandResult<Option<PeerInboxClaim>> {
    let user_root = state.user_root();
    let caller = window.label().to_owned();
    let now = chrono::Utc::now().timestamp_millis();
    blocking(move || inbox::claim_for_window(&user_root, &caller, &thread_id, now)).await
}

/// 结算一次认领：`delivered=true` 表示用户段已落盘；`false` 释放认领，消息回到待投递。
/// 返回生效的消息数（迟到的结算为 0）。
#[tauri::command]
#[specta::specta]
pub async fn peer_inbox_settle(
    state: State<'_, AppState>,
    thread_id: String,
    claim_id: String,
    delivered: bool,
) -> CommandResult<u32> {
    let user_root = state.user_root();
    let now = chrono::Utc::now().timestamp_millis();
    blocking(move || {
        inbox::settle(&user_root, &thread_id, &claim_id, delivered, now)
            .map(|count| u32::try_from(count).unwrap_or(u32::MAX))
    })
    .await
}

/// 调用窗口应当投递、且还有排队消息的对话 id（启动、窗口重载、切换项目后补投用）。
#[tauri::command]
#[specta::specta]
pub async fn peer_inbox_pending(
    window: Window,
    state: State<'_, AppState>,
) -> CommandResult<Vec<String>> {
    let user_root = state.user_root();
    let caller = window.label().to_owned();
    blocking(move || inbox::pending_for_window(&user_root, &caller)).await
}
