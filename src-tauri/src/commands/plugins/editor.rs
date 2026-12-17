use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::file_manager::fs_dispatch::remote_profile_for;
use crate::commands::scope_guard::account_write_guard;
use crate::plugin::editor::write::DocumentFingerprint;
use crate::plugin::editor::{codes, read_document, resolve_document};
use crate::plugin::workspace::{
    PluginEditorDocumentInput, PluginEditorError, PluginEditorOpenRequest, PluginEditorSaveRequest,
    PluginEditorSaveResult, PluginEditorSession,
};
use crate::state::{AccountScopeToken, AppState};
#[cfg(feature = "gui")]
use tauri::State;

/// 用插件编辑器打开编辑器标签绑定的文件：宿主校验路径并读盘，插件只拿到文档 blob 与文件名。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_editor_open(
    state: State<'_, AppState>,
    request: PluginEditorOpenRequest,
) -> CommandResult<PluginEditorSession> {
    if remote_profile_for(&state, &request.path).await.is_some() {
        return Err(editor_error(PluginEditorError::PathDenied));
    }
    let resolved = {
        let guard = state.fs_guard.read().await;
        resolve_document(&guard, &request.path).map_err(editor_error)?
    };
    let service = &state.plugin_workspace;
    service
        .check_editor_open(&request, &resolved.display_name)
        .map_err(editor_error)?;
    let bytes = read_document(&resolved.path, service.blob_item_limit()).map_err(editor_error)?;
    let fingerprint = DocumentFingerprint::of(&resolved.path, &bytes).map_err(editor_error)?;
    service
        .open_editor_surface(
            &request,
            PluginEditorDocumentInput {
                path: resolved.path,
                bytes: &bytes,
                display_name: &resolved.display_name,
                fingerprint,
            },
            state.plugin_ui_port,
        )
        .map_err(editor_error)
}

/// 插件编辑器写回（bridge `editor.save_document`）：只写打开时绑定的文件，校验见
/// `plugin::workspace::editor_save`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_editor_save(
    state: State<'_, AppState>,
    request: PluginEditorSaveRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<PluginEditorSaveResult> {
    let _scope_guard = account_write_guard(&state, &scope_token, "plugin_editor_save").await?;
    let result = {
        let guard = state.fs_guard.read().await;
        state
            .plugin_workspace
            .save_editor_chunk(&request, &guard)
            .map_err(editor_error)?
    };
    if result.saved {
        if let Some(path) = state
            .plugin_workspace
            .editor_document_path(&request.instance_id)
        {
            crate::recent_edits::record(&path.to_string_lossy());
        }
    }
    Ok(result)
}

fn editor_error(error: PluginEditorError) -> SerializableError {
    match codes::editor_error_code(&error) {
        Some(code) => SerializableError::new(code, error.to_string()),
        None => match error {
            PluginEditorError::Workspace(inner) => super::workspace::workspace_error(inner),
            other => SerializableError::new(codes::PLUGIN_EDITOR_PATH_DENIED, other.to_string()),
        },
    }
}
