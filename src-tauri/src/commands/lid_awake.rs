//! 合盖继续工作命令薄入口；逻辑在 [`crate::lid_awake`]（macOS 专属，保护清单 §47）。
//!
//! 设置是本机级的（不是账号数据），不带 `AccountScopeToken`（登记见 `scope-token-exemptions.json`）。
//! 非 macOS 照常注册：`status` 返回 unsupported，其余返回错误，前端不渲染入口。

use crate::commands::error::{CommandResult, SerializableError};
use crate::lid_awake::{self, LidAwakeConfigPatch, LidAwakeStatus};

const LID_AWAKE_FAILED: &str = "LID_AWAKE_FAILED";

fn failed(error: impl std::fmt::Display) -> SerializableError {
    SerializableError::internal(LID_AWAKE_FAILED, error)
}

/// 当前状态（内存快照，不碰系统）。
#[tauri::command]
#[specta::specta]
pub fn lid_awake_status() -> CommandResult<LidAwakeStatus> {
    Ok(lid_awake::status())
}

/// 改设置（只改传入的字段）；打开时顺带登记后台助手。返回改完后的状态。
#[tauri::command]
#[specta::specta]
pub async fn lid_awake_set(patch: LidAwakeConfigPatch) -> CommandResult<LidAwakeStatus> {
    tauri::async_runtime::spawn_blocking(move || lid_awake::set(patch))
        .await
        .map_err(failed)?
        .map_err(failed)
}

/// 打开「系统设置 › 通用 › 登录项」。
#[tauri::command]
#[specta::specta]
pub fn lid_awake_open_login_items() -> CommandResult<()> {
    lid_awake::open_login_items().map_err(failed)
}

/// 关掉功能并注销后台助手。
#[tauri::command]
#[specta::specta]
pub async fn lid_awake_uninstall() -> CommandResult<LidAwakeStatus> {
    tauri::async_runtime::spawn_blocking(lid_awake::uninstall)
        .await
        .map_err(failed)?
        .map_err(failed)
}
