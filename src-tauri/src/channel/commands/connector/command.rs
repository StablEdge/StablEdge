//! 连接器启动 / 状态 / 停止的 tauri 命令（只在图形版里编）；实现在 [`crate::channel::commands_core`]，
//! 终端连接中心调同一份。
use crate::channel::account_inbound::AccountInboundStatus;
use crate::channel::commands_core;
use crate::channel::generated_status::ConnectorStatus;
use crate::commands::error::CommandResult;
use crate::state::AppState;
use tauri::State;

#[tauri::command]
#[specta::specta]
pub async fn channel_connector_start(state: State<'_, AppState>) -> CommandResult<ConnectorStatus> {
    commands_core::connector_start(&state).await
}

#[tauri::command]
#[specta::specta]
pub async fn channel_connector_status(
    state: State<'_, AppState>,
) -> CommandResult<ConnectorStatus> {
    Ok(commands_core::connector_status(&state).await)
}

/// 按账号的问题：上次启动时没带上的账号及原因（缺少凭据 / 要重新授权 / 启动失败，见
/// `account_skip`），加上运行中没有收消息连接的账号（Q148；T-0452 起各渠道能定位到账号的降级都按账号上报）。
/// 原因都在 `error_code` 里；空列表 = 都正常或从未启动过。
#[tauri::command]
#[specta::specta]
pub async fn channel_account_inbound_status(
    state: State<'_, AppState>,
) -> CommandResult<Vec<AccountInboundStatus>> {
    Ok(commands_core::inbound_status(&state).await)
}

#[tauri::command]
#[specta::specta]
pub async fn channel_connector_stop(state: State<'_, AppState>) -> CommandResult<ConnectorStatus> {
    commands_core::connector_stop(&state).await
}
