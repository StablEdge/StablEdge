//! 插件窗口中继命令（Q459，薄入口，业务在 `plugin::window::relay`）。
//!
//! 注入 `tauri::Window` 取调用方 label：发起窗口、插件身份与授权一律由宿主按 label / 会话裁定；
//! `plugin_window_relay_main` 只许主窗口调。

#[cfg(feature = "gui")]
use tauri::{AppHandle, State, Window};

use crate::commands::error::CommandResult;
use crate::plugin::window::{
    relay, PluginWindowRelayInvokeRequest, PluginWindowRelayMainRequest,
    PluginWindowRelayMainResult, PluginWindowRelayOutcome,
};
use crate::state::AppState;

/// 窗口壳页代插件发一条 `agent.lite.*` / `agent.trigger` / `account.*` 请求，由主窗口代发。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_relay_invoke(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    request: PluginWindowRelayInvokeRequest,
) -> CommandResult<PluginWindowRelayOutcome> {
    relay::invoke(&app, &state, window.label(), request).await
}

/// 主窗口这一端：就绪 / 卸下 / 应答 / 事件回推。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_relay_main(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    request: PluginWindowRelayMainRequest,
) -> CommandResult<PluginWindowRelayMainResult> {
    relay::main_op(&app, &state, window.label(), request)
}
