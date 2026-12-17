use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::plugin::workspace::{
    PluginWorkspaceAgentTriggerAuditRequest, PluginWorkspaceBlobBeginRequest,
    PluginWorkspaceBlobChunkRequest, PluginWorkspaceBlobRef, PluginWorkspaceBlobRequest,
    PluginWorkspaceBlobUploadRequest, PluginWorkspaceContextPublishRequest,
    PluginWorkspaceContextRequest, PluginWorkspaceContextSnapshot, PluginWorkspaceKvRequest,
    PluginWorkspaceKvSetRequest, PluginWorkspaceOpenExternalRequest, PluginWorkspaceOpenRequest,
    PluginWorkspaceSession, PluginWorkspaceStorageUsage,
};
use crate::state::{AccountScopeToken, AppState};
#[cfg(feature = "gui")]
use tauri::State;

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_open(
    state: State<'_, AppState>,
    request: PluginWorkspaceOpenRequest,
) -> CommandResult<PluginWorkspaceSession> {
    let session = state
        .plugin_workspace
        .open(request, state.plugin_ui_port)
        .map_err(workspace_error)?;
    // 示例卡按「最近用过这个插件」排插件先后（plugin::starter::usage）。
    crate::plugin::starter::usage::touch(
        &state.plugin_dir(),
        &session.plugin_id,
        chrono::Utc::now().timestamp_millis(),
    );
    Ok(session)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_close(
    state: State<'_, AppState>,
    instance_id: String,
) -> CommandResult<()> {
    state.plugin_workspace.close(&instance_id);
    Ok(())
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_publish_context(
    state: State<'_, AppState>,
    request: PluginWorkspaceContextPublishRequest,
) -> CommandResult<PluginWorkspaceContextSnapshot> {
    state
        .plugin_workspace
        .publish_context(&request.instance_id, &request.context_json)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_kv_get(
    state: State<'_, AppState>,
    request: PluginWorkspaceKvRequest,
) -> CommandResult<Option<String>> {
    state
        .plugin_workspace
        .kv_get(&request)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_kv_set(
    state: State<'_, AppState>,
    request: PluginWorkspaceKvSetRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = account_write_guard(&state, &scope_token, "plugin_workspace_kv_set").await?;
    state
        .plugin_workspace
        .kv_set(&request)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_kv_delete(
    state: State<'_, AppState>,
    request: PluginWorkspaceKvRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "plugin_workspace_kv_delete").await?;
    state
        .plugin_workspace
        .kv_delete(&request)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_storage_usage(
    state: State<'_, AppState>,
    request: PluginWorkspaceContextRequest,
) -> CommandResult<PluginWorkspaceStorageUsage> {
    state
        .plugin_workspace
        .storage_usage(&request.instance_id)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_blob_begin(
    state: State<'_, AppState>,
    request: PluginWorkspaceBlobBeginRequest,
) -> CommandResult<String> {
    state
        .plugin_workspace
        .blob_begin(&request)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_blob_chunk(
    state: State<'_, AppState>,
    request: PluginWorkspaceBlobChunkRequest,
) -> CommandResult<u64> {
    state
        .plugin_workspace
        .blob_chunk(&request)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_blob_commit(
    state: State<'_, AppState>,
    request: PluginWorkspaceBlobUploadRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<PluginWorkspaceBlobRef> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "plugin_workspace_blob_commit").await?;
    state
        .plugin_workspace
        .blob_commit(&request)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_blob_abort(
    state: State<'_, AppState>,
    request: PluginWorkspaceBlobUploadRequest,
) -> CommandResult<()> {
    state
        .plugin_workspace
        .blob_abort(&request)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_blob_delete(
    state: State<'_, AppState>,
    request: PluginWorkspaceBlobRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "plugin_workspace_blob_delete").await?;
    state
        .plugin_workspace
        .blob_delete(&request)
        .map_err(workspace_error)
}

/// 文件拖放摆渡：宿主读盘写进插件 blob 存储。只被宿主主窗口调用（拖放落点
/// 命中插件面板时），不暴露给 iframe Bridge——插件永远拿不到 OS 路径。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_drop_ingest(
    state: State<'_, AppState>,
    instance_id: String,
    paths: Vec<String>,
) -> CommandResult<Vec<PluginWorkspaceBlobRef>> {
    state
        .plugin_workspace
        .ingest_dropped_files(&instance_id, &paths)
        .map_err(workspace_error)
}

/// 把插件 blob 写到用户在「另存为」中选定的路径。路径由宿主对话框产生，
/// 不接受插件传入的任意路径。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_export_blob(
    state: State<'_, AppState>,
    instance_id: String,
    blob_id: String,
    destination: String,
) -> CommandResult<u64> {
    state
        .plugin_workspace
        .export_blob_to_path(&instance_id, &blob_id, &destination)
        .map_err(workspace_error)
}

/// 用户通过「打开文件」选定路径后，宿主读盘写入插件 blob，返回引用。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_open_file(
    state: State<'_, AppState>,
    instance_id: String,
    path: String,
    extensions: Vec<String>,
    max_bytes: u64,
) -> CommandResult<PluginWorkspaceBlobRef> {
    state
        .plugin_workspace
        .open_file_from_path(&instance_id, &path, &extensions, max_bytes)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_blob_list(
    state: State<'_, AppState>,
    request: PluginWorkspaceContextRequest,
) -> CommandResult<Vec<PluginWorkspaceBlobRef>> {
    state
        .plugin_workspace
        .blob_list(&request.instance_id)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_blob_resolve(
    state: State<'_, AppState>,
    request: PluginWorkspaceBlobRequest,
) -> CommandResult<PluginWorkspaceBlobRef> {
    state
        .plugin_workspace
        .blob_resolve(&request)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_open_external(
    state: State<'_, AppState>,
    request: PluginWorkspaceOpenExternalRequest,
) -> CommandResult<()> {
    state
        .plugin_workspace
        .open_external(&request)
        .map_err(workspace_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_workspace_agent_trigger_audit(
    state: State<'_, AppState>,
    request: PluginWorkspaceAgentTriggerAuditRequest,
) -> CommandResult<()> {
    state
        .plugin_workspace
        .audit_agent_trigger(&request)
        .map_err(workspace_error)
}

/// 错误映射在 [`super::workspace_error`]；`editor.rs` 等按 `super::workspace::workspace_error` 引用。
pub(super) use super::workspace_error::workspace_error;
