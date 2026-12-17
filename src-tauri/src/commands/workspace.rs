//! 工作区命令（薄入口）。改名、置顶、归档、排序、联调组、重定位、登记远程项目的主体在
//! `commands::workspace_core`（不挂 gui，终端桥共用），删项目在 `commands::workspace_host`。

use crate::commands::error::CommandResult;
use crate::commands::window_workspace::claim_for_window;
pub use crate::commands::workspace_core::WorkspaceInfo;
use crate::commands::workspace_core::{manage, remote_register, row_to_info, ws_err};
use crate::commands::workspace_host;
pub(crate) use crate::commands::workspace_sync::sync_runtime;
use crate::state::{AccountScopeToken, AppState};
use crate::storage::projects_home::{projects_home_state, set_projects_home};
use crate::storage::window_workspaces::active_row_for;
use crate::storage::workspace_ops::{
    list_workspaces, open_workspace_at_path, register_workspace, set_active_uuid, set_global_mode,
};
use crate::storage::workspace_reconcile::{
    workspace_integrity_report as build_workspace_integrity_report, WorkspaceIntegrityReport,
};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{State, Window};

mod archive;
mod composite;
mod order;
mod reconcile;
pub use archive::*;
pub use composite::*;
pub use order::*;
pub use reconcile::*;

async fn workspace_write_guard<'a>(
    state: &'a AppState,
    scope_token: &AccountScopeToken,
    operation: &'static str,
) -> CommandResult<tokio::sync::RwLockReadGuard<'a, ()>> {
    let guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(state, Some(scope_token), operation)?;
    Ok(guard)
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct WorkspaceStateResponse {
    pub mode: String,
    pub projects_home: Option<String>,
    pub projects_home_configured: bool,
    pub projects_home_availability: String,
    pub active_workspace: Option<WorkspaceInfo>,
    pub workspaces: Vec<WorkspaceInfo>,
}

/// e2e 数据目录覆盖生效时预置全局工作目录（见 `storage::e2e_projects_home`），写入后同步运行时。
/// 只编进 debug 构建；失败只记日志，前端照常出首登页。
#[cfg(debug_assertions)]
async fn preset_e2e_projects_home(state: &AppState) {
    let _scope = state.account_scope_write_lock.read().await;
    let user_root = state.user_root();
    let preset = crate::storage::e2e_projects_home::preset_if_e2e(
        &user_root,
        &state.config_dir,
        &state.resource_dir,
    );
    match preset {
        Ok(true) => {
            if let Err(error) = sync_runtime(state).await {
                tracing::warn!(%error, "e2e projects home sync failed");
            }
        }
        Ok(false) => {}
        Err(error) => tracing::warn!(%error, "e2e projects home preset failed"),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn workspace_get_state(
    state: State<'_, AppState>,
    window: Window,
) -> CommandResult<WorkspaceStateResponse> {
    #[cfg(debug_assertions)]
    preset_e2e_projects_home(&state).await;
    let home = projects_home_state(&state.user_root()).map_err(|e| ws_err("get_state.home", e))?;
    let active = active_row_for(&state.user_root(), window.label())
        .map_err(|e| ws_err("get_state.active", e))?;
    let list = list_workspaces(&state.user_root()).map_err(|e| ws_err("get_state.list", e))?;
    let mode = if active.is_some() {
        "workspace"
    } else {
        "global"
    };
    Ok(WorkspaceStateResponse {
        mode: mode.to_string(),
        projects_home: home
            .path
            .filter(|_| home.configured)
            .map(|path| path.to_string_lossy().to_string()),
        projects_home_configured: home.configured,
        projects_home_availability: home.availability,
        active_workspace: active.as_ref().map(row_to_info),
        workspaces: list.iter().map(row_to_info).collect(),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn workspace_set_global(
    state: State<'_, AppState>,
    window: Window,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = workspace_write_guard(&state, &scope_token, "workspace_set_global").await?;
    claim_for_window(&window, None);
    set_global_mode(&state.user_root()).map_err(|e| ws_err("set_global", e))?;
    sync_runtime(&state)
        .await
        .map_err(|e| ws_err("set_global.sync", e))?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn workspace_open(
    state: State<'_, AppState>,
    window: Window,
    path: String,
    name: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<WorkspaceInfo> {
    let _scope_guard = workspace_write_guard(&state, &scope_token, "workspace_open").await?;
    let path = PathBuf::from(path);
    let row =
        open_workspace_at_path(&state.user_root(), path, name).map_err(|e| ws_err("open", e))?;
    claim_for_window(&window, Some(&row.uuid));
    sync_runtime(&state)
        .await
        .map_err(|e| ws_err("open.sync", e))?;
    Ok(row_to_info(&row))
}

#[tauri::command]
#[specta::specta]
pub async fn workspace_set_active(
    state: State<'_, AppState>,
    window: Window,
    uuid: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = workspace_write_guard(&state, &scope_token, "workspace_set_active").await?;
    claim_for_window(&window, Some(&uuid));
    set_active_uuid(&state.user_root(), Some(&uuid)).map_err(|e| ws_err("set_active", e))?;
    sync_runtime(&state)
        .await
        .map_err(|e| ws_err("set_active.sync", e))?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn workspace_set_home(
    state: State<'_, AppState>,
    path: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = workspace_write_guard(&state, &scope_token, "workspace_set_home").await?;
    set_projects_home(
        &state.user_root(),
        &state.config_dir,
        &state.resource_dir,
        PathBuf::from(path),
    )
    .map_err(|e| ws_err("set_home", e))?;
    sync_runtime(&state)
        .await
        .map_err(|e| ws_err("set_home.sync", e))?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn workspace_rename(
    state: State<'_, AppState>,
    uuid: String,
    name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = workspace_write_guard(&state, &scope_token, "workspace_rename").await?;
    manage::rename(&state, &uuid, &name)
}

#[tauri::command]
#[specta::specta]
pub async fn workspace_set_pinned(
    state: State<'_, AppState>,
    uuid: String,
    pinned: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = workspace_write_guard(&state, &scope_token, "workspace_set_pinned").await?;
    manage::set_pinned(&state, &uuid, pinned)
}

/// 删除项目：只从 StablEdge 移除 workspace 记录并级联删除该项目下的对话（主体见
/// `workspace_host::delete_in_scope`，纯终端宿主共用）。
///
/// 项目目录（本地文件夹 / SSH 远端目录）是用户自己的数据，**绝不**随之删除；
/// 再次打开同一目录会经 `.sd` 标记复用原 uuid。
#[tauri::command]
#[specta::specta]
pub async fn workspace_delete(
    state: State<'_, AppState>,
    uuid: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = workspace_write_guard(&state, &scope_token, "workspace_delete").await?;
    workspace_host::delete_in_scope(&state, &uuid).await?;
    Ok(())
}

/// 注册 SSH 远程项目并设为激活工作区（主体见 `workspace_core::remote_register`，终端桥共用）：
/// 校验 profile → SFTP 确认远端目录存在 → 复用 / 写入远端 `.sd` 标记 → 落库（kind=ssh）→
/// 激活、登记窗口并同步 fs_guard 远程白名单。
#[tauri::command]
#[specta::specta]
pub async fn workspace_register_remote(
    state: State<'_, AppState>,
    window: Window,
    profile_id: String,
    remote_path: String,
    name: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<WorkspaceInfo> {
    let _scope_guard =
        workspace_write_guard(&state, &scope_token, "workspace_register_remote").await?;
    remote_register::register(&state, &profile_id, &remote_path, name, |uuid| {
        claim_for_window(&window, Some(uuid))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn workspace_register_existing(
    state: State<'_, AppState>,
    path: String,
    name: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<WorkspaceInfo> {
    let _scope_guard =
        workspace_write_guard(&state, &scope_token, "workspace_register_existing").await?;
    let row = register_workspace(&state.user_root(), PathBuf::from(path), name)
        .map_err(|e| ws_err("register", e))?;
    Ok(row_to_info(&row))
}

#[tauri::command]
#[specta::specta]
pub async fn workspace_integrity_report(
    state: State<'_, AppState>,
) -> CommandResult<WorkspaceIntegrityReport> {
    build_workspace_integrity_report(&state.user_root())
        .map_err(|error| ws_err("integrity_report", error))
}
