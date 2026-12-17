//! 插件包裹跨窗口拖拽命令（0.4.6，薄入口，业务在 `plugin::window::chip_drag`）。
//!
//! 注入 `tauri::Window` 取调用方 label：只许插件窗口壳页调，身份与会话由宿主按 label 裁定。

#[cfg(feature = "gui")]
use tauri::{AppHandle, Window};

use crate::commands::error::CommandResult;
use crate::plugin::window::chip_drag::{
    shell, PluginChipDragPollRequest, PluginChipDragPollResult, PluginChipDragSignalRequest,
    PluginChipDragSignalResult,
};

/// 壳页每帧一次：宿主读系统光标，回本窗口内的预览坐标与按键状态；在主窗口内时转主窗口画预览。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_chip_drag_poll(
    app: AppHandle,
    window: Window,
    request: PluginChipDragPollRequest,
) -> CommandResult<PluginChipDragPollResult> {
    shell::poll(&app, &window, request)
}

/// 壳页取消拖拽，或报「主键松开了」由宿主按系统光标落下（Release）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_chip_drag_signal(
    app: AppHandle,
    window: Window,
    request: PluginChipDragSignalRequest,
) -> CommandResult<PluginChipDragSignalResult> {
    shell::signal(&app, &window, request).await
}
