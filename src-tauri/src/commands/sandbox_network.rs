//! 设置 > Agent > 沙箱联网：查看联网助手状态、安装 / 修复 / 移除。
//!
//! 薄入口：本体在 `sandbox_network_core`（终端桥 `sandbox_network.*` 同用一份）。

use crate::commands::error::{CommandResult, SerializableError};
use crate::memory_core::SettingsInitiator;
use crate::sandbox_network_core::{self, SandboxNetworkAction};

pub use crate::sandbox_network_core::SandboxNetworkStatus;

/// 动作不认得时的原文（同改造前）。
const INVALID_ACTION: &str = "action must be install, repair, or remove";

#[tauri::command]
#[specta::specta]
pub async fn sandbox_network_status() -> CommandResult<SandboxNetworkStatus> {
    Ok(sandbox_network_core::status().await)
}

#[tauri::command]
#[specta::specta]
pub async fn sandbox_network_configure(action: String) -> CommandResult<SandboxNetworkStatus> {
    let action = SandboxNetworkAction::parse(&action)
        .ok_or_else(|| SerializableError::validation(INVALID_ACTION))?;
    let ctx = crate::host::context()
        .map_err(|error| SerializableError::internal(sandbox_network_core::SETUP_FAILED, error))?;
    sandbox_network_core::configure(ctx, action, SettingsInitiator::Desktop).await
}
