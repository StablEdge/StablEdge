//! 插件窗口订阅宿主事件（Q140，薄入口，业务在 `plugin::window::listen_bridge`）。
//!
//! 插件窗口没有 `core:event:allow-listen`，只能经这两条命令按白名单订阅；
//! 注入 `tauri::Webview` 取调用方 webview label 与推送目标。

#[cfg(feature = "gui")]
use tauri::{AppHandle, Webview};

use crate::commands::error::CommandResult;
use crate::plugin::window::listen_bridge;

/// 订阅一个白名单宿主事件，payload 经 `channel`（前端 `Channel` 的 `__CHANNEL__:<id>`）
/// 推回本窗口；返回订阅 id。非插件窗口或白名单外事件返回 `PLUGIN_WINDOW_COMMAND_DENIED`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_listen(
    app: AppHandle,
    webview: Webview,
    event: String,
    channel: String,
) -> CommandResult<u32> {
    listen_bridge::listen(&app, &webview, &event, &channel)
}

/// 退订本窗口的一条订阅；id 不存在或不属于本窗口时静默成功。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_unlisten(
    app: AppHandle,
    webview: Webview,
    id: u32,
) -> CommandResult<()> {
    listen_bridge::unlisten(&app, webview.label(), id)
}
