use serde::Serialize;
use specta::Type;
use tauri::State;

use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::oauth::service::{
    self as oauth_service, credential_error, oauth_declaration, oauth_error,
};
use crate::state::{AccountScopeToken, AppState};

#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginCredentialStatus {
    pub credential_id: String,
    pub label: String,
    pub kind: String,
    pub configured: bool,
    pub oauth: Option<crate::plugin::oauth::PluginOAuthStatus>,
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_credentials_list(
    state: State<'_, AppState>,
    plugin_id: String,
) -> CommandResult<Vec<PluginCredentialStatus>> {
    let scope = state.account_scope_snapshot();
    let (_, declarations) = crate::plugin::credentials::declared(&scope.user_root, &plugin_id)
        .map_err(credential_error)?;
    declarations
        .into_iter()
        .map(|declaration| {
            let oauth = if declaration.kind == crate::plugin::manifest::PluginCredentialKind::Oauth2
            {
                Some(
                    state
                        .plugin_oauth
                        .status(&scope, &plugin_id, &declaration)
                        .map_err(oauth_error)?,
                )
            } else {
                None
            };
            let configured = if let Some(status) = &oauth {
                status.authorized
            } else {
                state
                    .keyring
                    .load_v2_plugin_secret(&scope, &plugin_id, &declaration.id)
                    .map_err(|error| {
                        credential_error(format!("PLUGIN_CREDENTIAL_KEYRING:{error}"))
                    })?
                    .is_some()
            };
            Ok(PluginCredentialStatus {
                credential_id: declaration.id,
                label: declaration.label,
                kind: match declaration.kind {
                    crate::plugin::manifest::PluginCredentialKind::Static => "static",
                    crate::plugin::manifest::PluginCredentialKind::Oauth2 => "oauth2",
                }
                .to_owned(),
                configured,
                oauth,
            })
        })
        .collect()
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_credential_set(
    state: State<'_, AppState>,
    plugin_id: String,
    credential_id: String,
    secret: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "plugin_credential_set",
    )?;
    if secret.is_empty() || secret.len() > crate::plugin::credentials::MAX_PLUGIN_CREDENTIAL_BYTES {
        return Err(SerializableError::new(
            "PLUGIN_CREDENTIAL_VALUE_INVALID",
            "凭据不能为空且不能超过 16 KiB",
        ));
    }
    let scope = state.account_scope_snapshot();
    let declaration = crate::plugin::credentials::declaration_for_slot(
        &scope.user_root,
        &plugin_id,
        &credential_id,
    )
    .map_err(credential_error)?;
    if declaration.kind != crate::plugin::manifest::PluginCredentialKind::Static {
        return Err(SerializableError::new(
            "PLUGIN_CREDENTIAL_KIND_MISMATCH",
            "OAuth 凭据必须通过授权流程配置",
        ));
    }
    state
        .keyring
        .store_v2_plugin_secret(&scope, &plugin_id, &credential_id, &secret)
        .map_err(|error| credential_error(format!("PLUGIN_CREDENTIAL_KEYRING:{error}")))
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_credential_delete(
    state: State<'_, AppState>,
    plugin_id: String,
    credential_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "plugin_credential_delete",
    )?;
    let scope = state.account_scope_snapshot();
    let declaration = crate::plugin::credentials::declaration_for_slot(
        &scope.user_root,
        &plugin_id,
        &credential_id,
    )
    .map_err(credential_error)?;
    if declaration.kind != crate::plugin::manifest::PluginCredentialKind::Static {
        return Err(SerializableError::new(
            "PLUGIN_CREDENTIAL_KIND_MISMATCH",
            "OAuth 凭据必须通过断开授权清除",
        ));
    }
    state
        .keyring
        .delete_v2_plugin_secret(&scope, &plugin_id, &credential_id)
        .map_err(|error| credential_error(format!("PLUGIN_CREDENTIAL_KEYRING:{error}")))
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_oauth_client_secret_set(
    state: State<'_, AppState>,
    plugin_id: String,
    credential_id: String,
    secret: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    oauth_service::client_secret_set(&state, &scope_token, &plugin_id, &credential_id, &secret)
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_oauth_client_secret_delete(
    state: State<'_, AppState>,
    plugin_id: String,
    credential_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "plugin_oauth_client_secret_delete",
    )?;
    let scope = state.account_scope_snapshot();
    oauth_declaration(&scope.user_root, &plugin_id, &credential_id)?;
    state
        .plugin_oauth
        .delete_client_secret(&scope, &plugin_id, &credential_id)
        .map_err(oauth_error)
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_oauth_begin(
    state: State<'_, AppState>,
    plugin_id: String,
    credential_id: String,
) -> CommandResult<crate::plugin::oauth::PluginOAuthBeginResult> {
    oauth_service::begin_gui(&state, &plugin_id, &credential_id).await
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_oauth_disconnect(
    state: State<'_, AppState>,
    plugin_id: String,
    credential_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    oauth_service::disconnect(&state, &scope_token, &plugin_id, &credential_id)
        .await
        .map(|_revoked| ())
}
