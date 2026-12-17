use super::{emit_registry_changed, registry_error};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::plugin::host_permissions::PluginHostPermissionGrant;
use crate::plugin::registry::PluginWorkspacePermissionGrant;
use crate::plugin::window::resident;
use crate::state::{AccountScopeToken, AppState};
#[cfg(feature = "gui")]
use tauri::State;

fn invalid_grant() -> SerializableError {
    SerializableError::new(
        "PLUGIN_WORKSPACE_PERMISSION_INVALID",
        "permission must be an optional workspace-scoped permission declared by the plugin",
    )
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_permission_list(
    state: State<'_, AppState>,
    plugin_id: String,
    workspace_id: String,
) -> CommandResult<Vec<PluginWorkspacePermissionGrant>> {
    let registry = state.plugin_manager.registry();
    let record = registry
        .get(&plugin_id)
        .map_err(registry_error)?
        .ok_or_else(|| SerializableError::new("PLUGIN_NOT_FOUND", "插件不存在"))?;
    if !record
        .manifest
        .effective_workspaces()
        .iter()
        .any(|workspace| workspace.id == workspace_id)
    {
        return Err(SerializableError::new(
            "PLUGIN_WORKSPACE_NOT_FOUND",
            "插件工作区不存在",
        ));
    }
    registry
        .list_workspace_permissions(&plugin_id, &workspace_id)
        .map_err(registry_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_permission_set(
    state: State<'_, AppState>,
    plugin_id: String,
    workspace_id: String,
    permission: String,
    granted: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<PluginWorkspacePermissionGrant>> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "plugin_workspace_permission_set").await?;
    let registry = state.plugin_manager.registry();
    if !registry
        .set_optional_workspace_permission(&plugin_id, &workspace_id, &permission, granted)
        .map_err(registry_error)?
    {
        return Err(invalid_grant());
    }
    // 权限变化后旧 session/token 不能继续携带旧能力；grant 也重建会话，确保
    // iframe 与宿主看到同一份权限快照。既有窗口关闭；授予时把关窗前开着的主窗口按新授权
    // 重开（不抢焦点），撤销只关不开。
    let reopen = resident::close_for_permission_change(&state, &plugin_id, granted);
    state.plugin_workspace.revoke_plugin(&plugin_id);
    emit_registry_changed(&state, &plugin_id, None);
    resident::reopen_after_grant(&state, &plugin_id, &reopen);
    registry
        .list_workspace_permissions(&plugin_id, &workspace_id)
        .map_err(registry_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_host_permission_list(
    state: State<'_, AppState>,
    plugin_id: String,
) -> CommandResult<Vec<PluginHostPermissionGrant>> {
    let registry = state.plugin_manager.registry();
    if registry.get(&plugin_id).map_err(registry_error)?.is_none() {
        return Err(SerializableError::new("PLUGIN_NOT_FOUND", "插件不存在"));
    }
    registry
        .list_host_permissions(&plugin_id)
        .map_err(registry_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_host_permission_set(
    state: State<'_, AppState>,
    plugin_id: String,
    permission: String,
    granted: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<PluginHostPermissionGrant>> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "plugin_host_permission_set").await?;
    let registry = state.plugin_manager.registry();
    if !registry
        .set_optional_host_permission(&plugin_id, &permission, granted)
        .map_err(registry_error)?
    {
        return Err(SerializableError::new(
            "PLUGIN_HOST_PERMISSION_INVALID",
            "permission must be an optional Host permission declared by the plugin",
        ));
    }
    let reopen = resident::close_for_permission_change(&state, &plugin_id, granted);
    state.plugin_workspace.revoke_plugin(&plugin_id);
    emit_registry_changed(&state, &plugin_id, None);
    resident::reopen_after_grant(&state, &plugin_id, &reopen);
    registry
        .list_host_permissions(&plugin_id)
        .map_err(registry_error)
}
