//! 设置页「打开系统通知设置」（系统通知方案 R10）：前端的 shell 插件只放行 http / https /
//! mailto / tel，打不开 `ms-settings:`，由宿主打开。

use crate::commands::error::CommandResult;

const LOG_TARGET: &str = "desktop_notification";

/// 打开系统的通知设置页，返回打开了没有。只有 Windows 有这个页面；其它平台和打开失败都回
/// `false`，前端退回只显示文字路径。
#[tauri::command]
#[specta::specta]
pub async fn desktop_notify_open_os_settings() -> CommandResult<bool> {
    Ok(
        crate::security::open_notification_settings().unwrap_or_else(|error| {
            tracing::warn!(target: LOG_TARGET, %error, "open notification settings failed");
            false
        }),
    )
}
