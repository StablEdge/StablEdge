//! 插件窗口间通信命令（W4，薄入口，业务在 `plugin::window::messaging`）。
//!
//! 注入 `tauri::Window` 取调用方 label：插件 id 与发送方身份由宿主按 label / 会话裁定。

#[cfg(feature = "gui")]
use tauri::{AppHandle, State, Window};

use crate::commands::error::CommandResult;
use crate::plugin::window::{
    self, PluginSurfacePostMessageRequest, PluginSurfacePostMessageResult,
};
use crate::state::AppState;

/// 把一条插件消息转发给同插件的其他窗口（`emit_to`，不广播）；返回宿主裁定的发送方身份。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_surface_post_message(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    request: PluginSurfacePostMessageRequest,
) -> CommandResult<PluginSurfacePostMessageResult> {
    window::post_message(&app, &state, window.label(), request)
}
