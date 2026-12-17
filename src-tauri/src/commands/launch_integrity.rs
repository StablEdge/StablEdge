//! 更新前后完整性告警的查询与确认（`storage::launch_integrity`）。
//!
//! 启动时记录的跨版本新增孤儿数会一直保留，直到用户在设置页确认，
//! 保证告警不会因为一次同版本重启而被覆盖。

use crate::commands::error::{CommandResult, SerializableError};
use crate::state::{AccountScopeToken, AppState};
use crate::storage::launch_integrity::{self, LaunchIntegrityStatus};
use tauri::State;

pub mod codes {
    pub const STATUS_FAILED: &str = "STORAGE_INTEGRITY_STATUS_FAILED";
}

#[tauri::command]
#[specta::specta]
pub async fn storage_launch_integrity_status(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<Option<LaunchIntegrityStatus>> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "storage_launch_integrity_status",
    )?;
    launch_integrity::read_status(&state.config_dir, &state.account_scope_snapshot())
        .map_err(|error| SerializableError::new(codes::STATUS_FAILED, error))
}

#[tauri::command]
#[specta::specta]
pub async fn storage_launch_integrity_acknowledge(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<Option<LaunchIntegrityStatus>> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "storage_launch_integrity_acknowledge",
    )?;
    launch_integrity::acknowledge_new_orphans(&state.config_dir, &state.account_scope_snapshot())
        .map_err(|error| SerializableError::new(codes::STATUS_FAILED, error))
}
