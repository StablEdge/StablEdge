//! 对账与项目重定位命令（薄入口）：`workspace_reconcile_preview`、`workspace_relocate_preview`
//! （0.4.7）、`workspace_reconcile_confirm`。重定位的预览与确认主体在
//! `commands::workspace_core::relocate`（终端桥共用），判定与落地在 `storage::workspace_reconcile`。

use std::path::PathBuf;
use tauri::State;

use super::ws_err;
use crate::commands::error::CommandResult;
use crate::commands::workspace_core::relocate;
use crate::state::{AccountScopeToken, AppState};
use crate::storage::workspace_reconcile::{
    workspace_reconcile_dry_run, WorkspaceReconcileApplyRequest, WorkspaceReconcileApplyResult,
    WorkspaceReconcilePlan,
};

/// 持作用域读锁并核作用域（这三条命令的令牌可缺省）。
async fn scope_guard<'a>(
    state: &'a AppState,
    scope_token: Option<&AccountScopeToken>,
    operation: &'static str,
) -> CommandResult<tokio::sync::RwLockReadGuard<'a, ()>> {
    let guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(state, scope_token, operation)?;
    Ok(guard)
}

#[tauri::command]
#[specta::specta]
pub async fn workspace_reconcile_preview(
    state: State<'_, AppState>,
    path: String,
    name: Option<String>,
    scope_token: Option<AccountScopeToken>,
) -> CommandResult<WorkspaceReconcilePlan> {
    let _scope_guard =
        scope_guard(&state, scope_token.as_ref(), "workspace_reconcile_preview").await?;
    workspace_reconcile_dry_run(&state.user_root(), PathBuf::from(path), name)
        .map_err(|error| ws_err("reconcile_preview", error))
}

/// 重定位模式的 dry-run：项目 `uuid` 改到用户选的目录 `path`（判定表见接口-A §3.1）。
/// 确认沿用 [`workspace_reconcile_confirm`]（`plan.relocateUuid` 有值）。
#[tauri::command]
#[specta::specta]
pub async fn workspace_relocate_preview(
    state: State<'_, AppState>,
    uuid: String,
    path: String,
    scope_token: Option<AccountScopeToken>,
) -> CommandResult<WorkspaceReconcilePlan> {
    let _scope_guard =
        scope_guard(&state, scope_token.as_ref(), "workspace_relocate_preview").await?;
    relocate::preview(&state, &uuid, PathBuf::from(path)).await
}

#[tauri::command]
#[specta::specta]
pub async fn workspace_reconcile_confirm(
    state: State<'_, AppState>,
    request: WorkspaceReconcileApplyRequest,
    scope_token: Option<AccountScopeToken>,
) -> CommandResult<WorkspaceReconcileApplyResult> {
    let _scope_guard =
        scope_guard(&state, scope_token.as_ref(), "workspace_reconcile_confirm").await?;
    relocate::confirm(&state, request).await
}
