use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::plugins::PluginPackResult;
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use std::path::PathBuf;
#[cfg(feature = "gui")]
use tauri::State;

use super::broker::{self, StudioValidationReport};
use super::close_preview_workspace;
use super::generated_contract::StudioGrant;
use super::service::{StudioPreviewSession, STUDIO_DISABLED, STUDIO_IO_ERROR};
use super::studio_gate::ensure_studio_enabled;

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_studio_grant_open(
    state: State<'_, AppState>,
    project_root: String,
) -> CommandResult<StudioGrant> {
    ensure_studio_enabled(state.user_config.read().await.plugin_studio_enabled)?;
    let requested = PathBuf::from(project_root);
    let canonical = {
        let guard = state.fs_guard.read().await;
        guard
            .validate_allowlist_entry(&requested)
            .map_err(|reason| SerializableError::new(STUDIO_DISABLED, reason))?
    };
    close_preview_workspace(&state).await;
    Ok(state.plugin_studio.open(canonical).await)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_studio_grant_status(
    state: State<'_, AppState>,
) -> CommandResult<Option<StudioGrant>> {
    Ok(state.plugin_studio.status().await)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_studio_grant_revoke(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "plugin_studio_grant_revoke").await?;
    close_preview_workspace(&state).await;
    Ok(state.plugin_studio.revoke().await)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_studio_validate(
    state: State<'_, AppState>,
) -> CommandResult<StudioValidationReport> {
    let seed = state
        .keyring
        .get_or_create_plugin_creator_seed()
        .map_err(|error| SerializableError::new(STUDIO_IO_ERROR, error.to_string()))?;
    let key = crate::plugin::creator_identity::signing_key(seed);
    Ok(broker::validate(&state.plugin_studio, &key).await)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_studio_pack(
    state: State<'_, AppState>,
    output_path: String,
) -> CommandResult<PluginPackResult> {
    let root = state
        .plugin_studio
        .project_root()
        .await
        .map_err(studio_error)?;
    let seed = state
        .keyring
        .get_or_create_plugin_creator_seed()
        .map_err(|error| SerializableError::new(STUDIO_IO_ERROR, error.to_string()))?;
    let key = crate::plugin::creator_identity::signing_key(seed);
    let output = PathBuf::from(output_path);
    let artifact = crate::plugin::pack::PluginPackService
        .pack(&root, &output, &key)
        .map_err(|error| SerializableError::new(error.protocol_code(), error.to_string()))?;
    Ok(PluginPackResult {
        package_path: output.to_string_lossy().into_owned(),
        plugin_id: artifact.manifest.plugin_id,
        version: artifact.manifest.version,
        package_sha256: artifact.sha256,
    })
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_studio_preview_start(
    state: State<'_, AppState>,
    local_mode_workers: Option<Vec<String>>,
) -> CommandResult<StudioPreviewSession> {
    ensure_studio_enabled(state.user_config.read().await.plugin_studio_enabled)?;
    let seed = state
        .keyring
        .get_or_create_plugin_creator_seed()
        .map_err(|error| SerializableError::new(STUDIO_IO_ERROR, error.to_string()))?;
    let key = crate::plugin::creator_identity::signing_key(seed);
    close_preview_workspace(&state).await;
    super::preview::start(
        &state.plugin_studio,
        &state.user_root(),
        &key,
        &state.plugin_workspace,
        state.plugin_ui_port,
        &local_mode_workers.unwrap_or_default(),
    )
    .await
    .map_err(studio_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_studio_preview_status(
    state: State<'_, AppState>,
) -> CommandResult<Option<StudioPreviewSession>> {
    Ok(state.plugin_studio.preview_status().await)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_studio_preview_stop(state: State<'_, AppState>) -> CommandResult<bool> {
    close_preview_workspace(&state).await;
    state
        .plugin_studio
        .stop_preview()
        .await
        .map_err(studio_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_studio_dev_install(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<StudioPreviewSession> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "plugin_studio_dev_install").await?;
    super::preview::install_dev(&state.plugin_studio)
        .await
        .map_err(studio_error)
}

fn studio_error(message: String) -> SerializableError {
    let code = message
        .split_once(':')
        .map(|(code, _)| code.to_string())
        .unwrap_or_else(|| STUDIO_IO_ERROR.to_string());
    SerializableError::new(code, message)
}
