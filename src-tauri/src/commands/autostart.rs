//! 开机启动命令薄入口；逻辑在 [`crate::autostart`]。
//!
//! 开机启动项属于本机 / 本 OS 用户级配置，不是账号数据，因此不带
//! `AccountScopeToken`（登记见 `scope-token-exemptions.json`）。

use crate::autostart::{self, codes, AutostartStatus};
use crate::commands::error::{CommandResult, SerializableError};
use crate::settings_core::SettingsInitiator;

/// 读取开机启动状态（Windows 下路径漂移时顺带纠正为当前 exe）。
#[tauri::command]
#[specta::specta]
pub async fn app_autostart_get() -> CommandResult<AutostartStatus> {
    crate::runtime::spawn_blocking(autostart::status)
        .await
        .map_err(|e| SerializableError::internal(codes::AUTOSTART_READ_FAILED, e))?
}

/// 开启 / 关闭开机启动，返回写入后的状态。
#[tauri::command]
#[specta::specta]
pub async fn app_autostart_set(enabled: bool) -> CommandResult<AutostartStatus> {
    crate::runtime::spawn_blocking(move || autostart::set(enabled, SettingsInitiator::Desktop))
        .await
        .map_err(|e| SerializableError::internal(codes::AUTOSTART_WRITE_FAILED, e))?
}
