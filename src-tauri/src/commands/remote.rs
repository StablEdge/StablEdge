//! `ssh_*` 域命令（薄入口，主体在不挂 gui 的 [`crate::commands::remote_core`]，终端桥共用）。
//!
//! - [`ssh_profile_list`] / [`ssh_profile_save`] / [`ssh_profile_delete`]：
//!   连接配置 CRUD（凭据只进 OS keyring，宿主永不回传）。
//! - [`ssh_test_connection`]：单次建连测试；首次连接返回 `unknown_host` +
//!   指纹供前端弹确认框，指纹变更返回 `host_key_mismatch` 阻断。
//! - [`ssh_trust_host`]：用户确认指纹后写入 `ssh_known_host`（TOFU）。
//! - [`ssh_list_remote_dir`]：远端目录浏览（新建远程项目时选路径；
//!   用户驱动、非 agent 通道，不经 fs_guard 远程白名单）。

use crate::commands::error::CommandResult;
use crate::commands::remote_core;
use crate::remote::profile::{SshProfileInfo, SshProfileSaveRequest};
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

pub use crate::commands::remote_core::{RemoteDirEntryInfo, SshTestConnectionResult};

#[tauri::command]
#[specta::specta]
pub async fn ssh_profile_list(state: State<'_, AppState>) -> CommandResult<Vec<SshProfileInfo>> {
    remote_core::list(&state)
}

#[tauri::command]
#[specta::specta]
pub async fn ssh_profile_save(
    state: State<'_, AppState>,
    request: SshProfileSaveRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<SshProfileInfo> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "ssh_profile_save",
    )?;
    remote_core::save(&state, request).await
}

#[tauri::command]
#[specta::specta]
pub async fn ssh_profile_delete(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "ssh_profile_delete",
    )?;
    remote_core::delete(&state, &id).await
}

#[tauri::command]
#[specta::specta]
pub async fn ssh_test_connection(
    state: State<'_, AppState>,
    profile_id: String,
) -> CommandResult<SshTestConnectionResult> {
    remote_core::test(&state, &profile_id).await
}

/// 使用尚未保存的表单参数实际建连；不会写 user.db 或系统凭据管理器。
#[tauri::command]
#[specta::specta]
pub async fn ssh_test_connection_draft(
    state: State<'_, AppState>,
    request: SshProfileSaveRequest,
) -> CommandResult<SshTestConnectionResult> {
    remote_core::test_draft(&state, request).await
}

#[tauri::command]
#[specta::specta]
pub async fn ssh_trust_host(
    state: State<'_, AppState>,
    host: String,
    port: u16,
    fingerprint: String,
    key_type: String,
) -> CommandResult<()> {
    remote_core::trust(&state, &host, port, &fingerprint, &key_type)
}

#[tauri::command]
#[specta::specta]
pub async fn ssh_list_remote_dir(
    state: State<'_, AppState>,
    profile_id: String,
    path: String,
) -> CommandResult<Vec<RemoteDirEntryInfo>> {
    remote_core::list_dir(&state, &profile_id, &path).await
}
