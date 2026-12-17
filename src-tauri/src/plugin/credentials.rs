use std::collections::HashSet;

use rusqlite::params;

use crate::plugin::host_net::HostNetCredentialInjection;
use crate::plugin::manifest::{PluginCredentialKind, PluginCredentialManifest, PluginManifest};
use crate::plugin_worker::types::WorkerCaller;
use crate::security::keyring::ApiKeyStore;
use crate::state::AccountScopeSnapshot;
use crate::storage::db::user_schema::open_user_db;

pub const MAX_PLUGIN_CREDENTIAL_BYTES: usize = 16 * 1024;

pub struct ResolvedFetchCredentials {
    pub injections: Vec<HostNetCredentialInjection>,
    pub has_oauth: bool,
}

pub fn declared(
    user_root: &std::path::Path,
    plugin_id: &str,
) -> Result<(String, Vec<PluginCredentialManifest>), String> {
    let conn = open_user_db(user_root).map_err(|error| format!("PLUGIN_CREDENTIAL_DB:{error}"))?;
    let (status, raw): (String, String) = conn
        .query_row(
            "SELECT status, manifest_json FROM plugin_registry WHERE plugin_id=?1",
            [plugin_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| "PLUGIN_CREDENTIAL_PLUGIN_NOT_FOUND".to_owned())?;
    let manifest: PluginManifest =
        serde_json::from_str(&raw).map_err(|_| "PLUGIN_CREDENTIAL_MANIFEST_INVALID".to_owned())?;
    Ok((status, manifest.credentials))
}

pub fn declaration_for_slot(
    user_root: &std::path::Path,
    plugin_id: &str,
    credential_id: &str,
) -> Result<PluginCredentialManifest, String> {
    let (status, declarations) = declared(user_root, plugin_id)?;
    if matches!(status.as_str(), "uninstalled" | "uninstalling") {
        return Err("PLUGIN_CREDENTIAL_PLUGIN_NOT_FOUND".to_owned());
    }
    declarations
        .into_iter()
        .find(|credential| credential.id == credential_id)
        .ok_or_else(|| "PLUGIN_CREDENTIAL_NOT_DECLARED".to_owned())
}

pub fn declaration_for_enabled_version(
    user_root: &std::path::Path,
    plugin_id: &str,
    plugin_version: &str,
    credential_id: &str,
) -> Result<PluginCredentialManifest, String> {
    let conn = open_user_db(user_root).map_err(|error| format!("PLUGIN_CREDENTIAL_DB:{error}"))?;
    let raw: String = conn
        .query_row(
            "SELECT manifest_json FROM plugin_registry
             WHERE plugin_id=?1 AND version=?2 AND status='enabled'",
            params![plugin_id, plugin_version],
            |row| row.get(0),
        )
        .map_err(|_| "PLUGIN_CREDENTIAL_PLUGIN_DISABLED".to_owned())?;
    let manifest: PluginManifest =
        serde_json::from_str(&raw).map_err(|_| "PLUGIN_CREDENTIAL_MANIFEST_INVALID".to_owned())?;
    manifest
        .credentials
        .into_iter()
        .find(|credential| credential.id == credential_id)
        .ok_or_else(|| "PLUGIN_CREDENTIAL_NOT_DECLARED".to_owned())
}

pub async fn resolve_for_fetch(
    keyring: &ApiKeyStore,
    oauth_broker: &crate::plugin::oauth::PluginOAuthBroker,
    scope: &AccountScopeSnapshot,
    caller: &WorkerCaller,
    refs: &[String],
    request_url: &str,
    force_oauth_refresh: bool,
) -> Result<ResolvedFetchCredentials, String> {
    if refs.is_empty() {
        return Ok(ResolvedFetchCredentials {
            injections: Vec::new(),
            has_oauth: false,
        });
    }
    if refs.len() > 8 {
        return Err("PLUGIN_CREDENTIAL_TOO_MANY_REFS".to_owned());
    }
    let conn =
        open_user_db(&scope.user_root).map_err(|error| format!("PLUGIN_CREDENTIAL_DB:{error}"))?;
    let raw: String = conn
        .query_row(
            "SELECT manifest_json FROM plugin_registry
             WHERE plugin_id=?1 AND version=?2 AND status='enabled'",
            params![caller.plugin_id, caller.plugin_version],
            |row| row.get(0),
        )
        .map_err(|_| "PLUGIN_CREDENTIAL_PLUGIN_DISABLED".to_owned())?;
    let manifest: PluginManifest =
        serde_json::from_str(&raw).map_err(|_| "PLUGIN_CREDENTIAL_MANIFEST_INVALID".to_owned())?;
    let url =
        url::Url::parse(request_url).map_err(|_| "PLUGIN_CREDENTIAL_URL_INVALID".to_owned())?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
    {
        return Err("PLUGIN_CREDENTIAL_ORIGIN_DENIED".to_owned());
    }
    let origin = url.origin().ascii_serialization();
    let mut seen_refs = HashSet::new();
    let mut seen_targets = HashSet::new();
    let mut resolved = Vec::with_capacity(refs.len());
    let mut has_oauth = false;
    for reference in refs {
        if !seen_refs.insert(reference.as_str()) {
            return Err("PLUGIN_CREDENTIAL_DUPLICATE_REF".to_owned());
        }
        let declaration = manifest
            .credentials
            .iter()
            .find(|credential| credential.id == *reference && credential.worker == caller.worker_id)
            .ok_or_else(|| "PLUGIN_CREDENTIAL_NOT_DECLARED".to_owned())?;
        if !declaration
            .allowed_origins
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(&origin))
        {
            return Err("PLUGIN_CREDENTIAL_ORIGIN_DENIED".to_owned());
        }
        let target = format!(
            "{:?}:{}",
            declaration.injection.location,
            declaration.injection.name.to_ascii_lowercase()
        );
        if !seen_targets.insert(target) {
            return Err("PLUGIN_CREDENTIAL_DUPLICATE_TARGET".to_owned());
        }
        let secret = match declaration.kind {
            PluginCredentialKind::Static => keyring
                .load_v2_plugin_secret(scope, &caller.plugin_id, &declaration.id)
                .map_err(|error| format!("PLUGIN_CREDENTIAL_KEYRING:{error}"))?
                .ok_or_else(|| "PLUGIN_CREDENTIAL_NOT_CONFIGURED".to_owned())?,
            PluginCredentialKind::Oauth2 => {
                has_oauth = true;
                oauth_broker
                    .ensure_access_token(
                        scope,
                        &caller.plugin_id,
                        declaration,
                        None,
                        force_oauth_refresh,
                    )
                    .await
                    .map_err(|error| error.to_string())?
                    .access_token
            }
        };
        resolved.push(HostNetCredentialInjection {
            location: declaration.injection.location,
            name: declaration.injection.name.clone(),
            prefix: declaration.injection.prefix.clone(),
            secret,
        });
    }
    Ok(ResolvedFetchCredentials {
        injections: resolved,
        has_oauth,
    })
}
