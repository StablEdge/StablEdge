//! 插件 OAuth 服务层的查找与错误换算（原来在 `commands::plugins::credentials`，挪过来给两边共用）。

use super::ServiceResult;
use crate::commands::error::SerializableError;
use crate::plugin::manifest::{PluginCredentialKind, PluginCredentialManifest};
use crate::plugin::oauth::PluginOAuthError;
use crate::state::AppState;

pub(crate) fn oauth_error(error: PluginOAuthError) -> SerializableError {
    if error.retryable {
        SerializableError::retryable(error.code, error.message)
    } else {
        SerializableError::new(error.code, error.message)
    }
}

pub(crate) fn credential_error(error: impl std::fmt::Display) -> SerializableError {
    let message = error.to_string();
    let code = message
        .split(':')
        .next()
        .unwrap_or("PLUGIN_CREDENTIAL_FAILED")
        .to_owned();
    SerializableError::new(code, message)
}

fn not_oauth() -> SerializableError {
    SerializableError::new("PLUGIN_CREDENTIAL_KIND_MISMATCH", "该凭据不是 OAuth 凭据")
}

/// 已登记插件的 OAuth 凭据声明（按账号库里的声明，断开授权、存 client secret 用）。
pub(crate) fn oauth_declaration(
    user_root: &std::path::Path,
    plugin_id: &str,
    credential_id: &str,
) -> ServiceResult<PluginCredentialManifest> {
    let declaration =
        crate::plugin::credentials::declaration_for_slot(user_root, plugin_id, credential_id)
            .map_err(credential_error)?;
    if declaration.kind != PluginCredentialKind::Oauth2 {
        return Err(not_oauth());
    }
    Ok(declaration)
}

/// 已安装插件（不含卸载中）的版本与 OAuth 凭据声明（发起授权用，按插件清单）。
pub(super) fn installed_oauth_declaration(
    state: &AppState,
    plugin_id: &str,
    credential_id: &str,
) -> ServiceResult<(String, PluginCredentialManifest)> {
    let not_found = || SerializableError::new("PLUGIN_CREDENTIAL_PLUGIN_NOT_FOUND", "插件不存在");
    let record = state
        .plugin_manager
        .registry()
        .get(plugin_id)
        .map_err(crate::commands::plugins::registry_error)?
        .ok_or_else(not_found)?;
    if matches!(record.status.as_str(), "uninstalled" | "uninstalling") {
        return Err(not_found());
    }
    let declaration = record
        .manifest
        .credentials
        .iter()
        .find(|credential| credential.id == credential_id)
        .cloned()
        .ok_or_else(|| {
            SerializableError::new("PLUGIN_CREDENTIAL_NOT_DECLARED", "插件未声明该凭据")
        })?;
    if declaration.kind != PluginCredentialKind::Oauth2 {
        return Err(not_oauth());
    }
    Ok((record.version, declaration))
}
