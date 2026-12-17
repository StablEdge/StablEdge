use crate::security::error::SecurityError;
use crate::security::keyring::ApiKeyStore;
use crate::state::AccountScopeSnapshot;
use crate::storage::db::open_user_db;
use chrono::Utc;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use specta::Type;
use std::path::{Path, PathBuf};

mod gc;

pub const KEYRING_V2_VERSION: &str = "v2";
pub const LEGACY_KEY_GC_MIN_VERSION: &str = "0.6.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredentialMigrationOutcome {
    Migrated,
    AlreadyVerified,
    SourceMissing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CredentialKind {
    AuthSession,
    ModelApiKey,
    Channel,
    Ssh,
    AiRuntime,
    Plugin,
    OAuth,
    BrowserVault,
    EnterpriseScript,
    EnvSecret,
    /// 本地 MCP 服务器专用密钥：`resource_id` = 服务器 id，`slot` = 变量名。
    Mcp,
}

impl CredentialKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::AuthSession => "auth_session",
            Self::ModelApiKey => "model_api_key",
            Self::Channel => "channel",
            Self::Ssh => "ssh",
            Self::AiRuntime => "ai_runtime",
            Self::Plugin => "plugin",
            Self::OAuth => "oauth",
            Self::BrowserVault => "browser_vault",
            Self::EnterpriseScript => "enterprise_script",
            Self::EnvSecret => "env_secret",
            Self::Mcp => "mcp",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredentialLocator {
    pub auth_tenant_id: String,
    pub principal_key: String,
    pub kind: CredentialKind,
    pub resource_id: String,
    pub slot: String,
}

impl CredentialLocator {
    pub fn for_scope(
        scope: &AccountScopeSnapshot,
        kind: CredentialKind,
        resource_id: impl Into<String>,
        slot: impl Into<String>,
    ) -> Result<Self, SecurityError> {
        let locator = Self {
            auth_tenant_id: scope.auth_tenant_id.clone(),
            principal_key: scope.principal_key.clone(),
            kind,
            resource_id: resource_id.into(),
            slot: slot.into(),
        };
        locator.validate()?;
        Ok(locator)
    }

    pub fn keyring_key(&self) -> Result<String, SecurityError> {
        self.validate()?;
        Ok(format!(
            "{}:{}:{}:{}:{}:{KEYRING_V2_VERSION}",
            self.auth_tenant_id,
            self.principal_key,
            self.kind.as_str(),
            self.resource_id,
            self.slot
        ))
    }

    pub fn resource_hash(&self) -> String {
        let digest = format!("{:x}", Sha256::digest(self.resource_id.as_bytes()));
        digest[..16].to_owned()
    }

    fn validate(&self) -> Result<(), SecurityError> {
        validate_component("auth_tenant_id", &self.auth_tenant_id)?;
        validate_component("principal_key", &self.principal_key)?;
        validate_component("resource_id", &self.resource_id)?;
        validate_component("slot", &self.slot)?;
        if !self.principal_key.starts_with("p2_") {
            return Err(SecurityError::Validation(
                "v2 credential keys require a stable p2 principal_key".to_owned(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CredentialState {
    Active,
    DeletePending,
    NeedsReauth,
}

impl CredentialState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::DeletePending => "delete_pending",
            Self::NeedsReauth => "needs_reauth",
        }
    }

    fn parse(value: &str) -> Result<Self, SecurityError> {
        match value {
            "active" => Ok(Self::Active),
            "delete_pending" => Ok(Self::DeletePending),
            "needs_reauth" => Ok(Self::NeedsReauth),
            other => Err(SecurityError::Validation(format!(
                "unknown credential registry state: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredentialRegistration {
    pub locator: CredentialLocator,
    pub keyring_key: String,
    pub state: CredentialState,
    pub legacy_key: Option<String>,
    pub delete_after_version: Option<String>,
    pub last_error_code: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CredentialRegistry {
    user_root: PathBuf,
    auth_tenant_id: String,
    principal_key: String,
}

impl CredentialRegistry {
    pub fn for_scope(scope: &AccountScopeSnapshot) -> Result<Self, SecurityError> {
        validate_component("auth_tenant_id", &scope.auth_tenant_id)?;
        validate_component("principal_key", &scope.principal_key)?;
        if !scope.principal_key.starts_with("p2_") {
            return Err(SecurityError::Validation(
                "credential registry requires a stable p2 principal_key".to_owned(),
            ));
        }
        Ok(Self {
            user_root: scope.user_root.clone(),
            auth_tenant_id: scope.auth_tenant_id.clone(),
            principal_key: scope.principal_key.clone(),
        })
    }

    pub fn register_active(&self, locator: &CredentialLocator) -> Result<(), SecurityError> {
        self.upsert(locator, CredentialState::Active, None, None, None)
    }

    pub fn mark_delete_pending(
        &self,
        locator: &CredentialLocator,
        legacy_key: &str,
        delete_after_version: &str,
    ) -> Result<(), SecurityError> {
        if legacy_key.is_empty()
            || legacy_key.len() > 2048
            || legacy_key.chars().any(char::is_control)
        {
            return Err(SecurityError::Validation(
                "legacy_key is not a valid keyring entry name".to_owned(),
            ));
        }
        validate_component("delete_after_version", delete_after_version)?;
        self.upsert(
            locator,
            CredentialState::DeletePending,
            Some(legacy_key),
            Some(delete_after_version),
            None,
        )
    }

    pub fn mark_needs_reauth(
        &self,
        locator: &CredentialLocator,
        error_code: Option<&str>,
    ) -> Result<(), SecurityError> {
        if let Some(code) = error_code {
            validate_component("error_code", code)?;
        }
        self.upsert(
            locator,
            CredentialState::NeedsReauth,
            None,
            None,
            error_code,
        )
    }

    pub fn list_current_scope(&self) -> Result<Vec<CredentialRegistration>, SecurityError> {
        let conn = self.open()?;
        let mut statement = conn
            .prepare(
                "SELECT credential_kind, resource_id, slot, keyring_key, state,
                        legacy_key, delete_after_version, last_error_code
                 FROM credential_registry
                 WHERE auth_tenant_id=?1 AND principal_key=?2
                 ORDER BY credential_kind, resource_id, slot",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![self.auth_tenant_id, self.principal_key], |row| {
                let kind = row.get::<_, String>(0)?;
                Ok((
                    kind,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, Option<String>>(7)?,
                ))
            })
            .map_err(db_error)?;
        rows.map(|row| {
            let (kind, resource_id, slot, keyring_key, state, legacy_key, delete_after, error) =
                row.map_err(db_error)?;
            Ok(CredentialRegistration {
                locator: CredentialLocator {
                    auth_tenant_id: self.auth_tenant_id.clone(),
                    principal_key: self.principal_key.clone(),
                    kind: parse_kind(&kind)?,
                    resource_id,
                    slot,
                },
                keyring_key,
                state: CredentialState::parse(&state)?,
                legacy_key,
                delete_after_version: delete_after,
                last_error_code: error,
            })
        })
        .collect()
    }

    pub fn find(
        &self,
        locator: &CredentialLocator,
    ) -> Result<Option<CredentialRegistration>, SecurityError> {
        self.ensure_scope(locator)?;
        Ok(self
            .list_current_scope()?
            .into_iter()
            .find(|row| row.locator == *locator))
    }

    pub fn store_secret(
        &self,
        keyring: &ApiKeyStore,
        locator: &CredentialLocator,
        secret: &str,
        replaced_legacy_key: Option<&str>,
        delete_after_version: &str,
    ) -> Result<(), SecurityError> {
        self.ensure_scope(locator)?;
        keyring.store_v2_secret(locator, secret)?;
        if keyring.load_v2_secret(locator)?.as_deref() != Some(secret) {
            return Err(SecurityError::Keyring(format!(
                "v2 credential verification failed: kind={} resource_hash={}",
                locator.kind.as_str(),
                locator.resource_hash()
            )));
        }
        match replaced_legacy_key {
            Some(legacy_key) => self.mark_delete_pending(locator, legacy_key, delete_after_version),
            None => self.register_active(locator),
        }
    }

    pub fn load_with_legacy(
        &self,
        keyring: &ApiKeyStore,
        locator: &CredentialLocator,
        legacy_keys: &[String],
        delete_after_version: &str,
    ) -> Result<Option<String>, SecurityError> {
        self.ensure_scope(locator)?;
        if let Some(secret) = keyring.load_v2_secret(locator)? {
            if self.find(locator)?.is_none() {
                self.register_active(locator)?;
            }
            return Ok(Some(secret));
        }
        for legacy_key in legacy_keys {
            match keyring.copy_verify_v2(locator, legacy_key)? {
                CredentialMigrationOutcome::Migrated
                | CredentialMigrationOutcome::AlreadyVerified => {
                    self.mark_delete_pending(locator, legacy_key, delete_after_version)?;
                    return keyring.load_v2_secret(locator);
                }
                CredentialMigrationOutcome::SourceMissing => {}
            }
        }
        if legacy_keys.is_empty() {
            self.mark_needs_reauth(locator, Some("CREDENTIAL_REAUTH_REQUIRED"))?;
        }
        Ok(None)
    }

    pub fn delete_secret(
        &self,
        keyring: &ApiKeyStore,
        locator: &CredentialLocator,
        legacy_keys: &[String],
    ) -> Result<(), SecurityError> {
        self.ensure_scope(locator)?;
        keyring.delete_v2_secret(locator)?;
        for legacy_key in legacy_keys {
            keyring.delete_raw(legacy_key)?;
        }
        let conn = self.open()?;
        conn.execute(
            "DELETE FROM credential_registry
             WHERE auth_tenant_id=?1 AND principal_key=?2 AND credential_kind=?3
               AND resource_id=?4 AND slot=?5",
            params![
                locator.auth_tenant_id,
                locator.principal_key,
                locator.kind.as_str(),
                locator.resource_id,
                locator.slot
            ],
        )
        .map_err(db_error)?;
        Ok(())
    }

    fn upsert(
        &self,
        locator: &CredentialLocator,
        state: CredentialState,
        legacy_key: Option<&str>,
        delete_after_version: Option<&str>,
        last_error_code: Option<&str>,
    ) -> Result<(), SecurityError> {
        self.ensure_scope(locator)?;
        let keyring_key = locator.keyring_key()?;
        let now = Utc::now().timestamp_millis();
        let (migrated_at, verified_at) = match state {
            CredentialState::Active => (None, Some(now)),
            CredentialState::DeletePending => (Some(now), Some(now)),
            CredentialState::NeedsReauth => (None, None),
        };
        self.open()?
            .execute(
                "INSERT INTO credential_registry (
                    auth_tenant_id, principal_key, credential_kind, resource_id, slot,
                    keyring_key, state, legacy_key, migrated_at_ms, verified_at_ms,
                    delete_after_version, last_error_code, updated_at_ms
                 ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)
                 ON CONFLICT(auth_tenant_id, principal_key, credential_kind, resource_id, slot)
                 DO UPDATE SET
                    keyring_key=excluded.keyring_key,
                    state=excluded.state,
                    legacy_key=excluded.legacy_key,
                    migrated_at_ms=COALESCE(
                        credential_registry.migrated_at_ms, excluded.migrated_at_ms
                    ),
                    verified_at_ms=excluded.verified_at_ms,
                    delete_after_version=excluded.delete_after_version,
                    last_error_code=excluded.last_error_code,
                    updated_at_ms=excluded.updated_at_ms",
                params![
                    locator.auth_tenant_id,
                    locator.principal_key,
                    locator.kind.as_str(),
                    locator.resource_id,
                    locator.slot,
                    keyring_key,
                    state.as_str(),
                    legacy_key,
                    migrated_at,
                    verified_at,
                    delete_after_version,
                    last_error_code,
                    now,
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    fn ensure_scope(&self, locator: &CredentialLocator) -> Result<(), SecurityError> {
        locator.validate()?;
        if locator.auth_tenant_id != self.auth_tenant_id
            || locator.principal_key != self.principal_key
        {
            return Err(SecurityError::Unauthorized(
                "credential locator does not belong to the active registry scope".to_owned(),
            ));
        }
        Ok(())
    }

    fn open(&self) -> Result<rusqlite::Connection, SecurityError> {
        open_user_db(Path::new(&self.user_root)).map_err(db_error)
    }
}

fn validate_component(label: &str, value: &str) -> Result<(), SecurityError> {
    if value.is_empty()
        || value.len() > 512
        || value
            .chars()
            .any(|character| character == ':' || character.is_control())
    {
        return Err(SecurityError::Validation(format!(
            "{label} is not a safe credential key component"
        )));
    }
    Ok(())
}

fn parse_kind(value: &str) -> Result<CredentialKind, SecurityError> {
    match value {
        "auth_session" => Ok(CredentialKind::AuthSession),
        "model_api_key" => Ok(CredentialKind::ModelApiKey),
        "channel" => Ok(CredentialKind::Channel),
        "ssh" => Ok(CredentialKind::Ssh),
        "ai_runtime" => Ok(CredentialKind::AiRuntime),
        "plugin" => Ok(CredentialKind::Plugin),
        "oauth" => Ok(CredentialKind::OAuth),
        "browser_vault" => Ok(CredentialKind::BrowserVault),
        "enterprise_script" => Ok(CredentialKind::EnterpriseScript),
        "env_secret" => Ok(CredentialKind::EnvSecret),
        "mcp" => Ok(CredentialKind::Mcp),
        other => Err(SecurityError::Validation(format!(
            "unknown credential kind: {other}"
        ))),
    }
}

fn db_error(error: rusqlite::Error) -> SecurityError {
    SecurityError::Validation(format!("credential registry: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::principal::{
        stable_principal, PrincipalKind, StorageScopeKey, PRINCIPAL_HASH_VERSION_V2,
    };
    use tempfile::tempdir;

    fn scope(root: &Path, tenant: &str, issuer: &str, kind: PrincipalKind) -> AccountScopeSnapshot {
        let principal = stable_principal(issuer, "same-subject", kind).unwrap();
        let storage = StorageScopeKey::for_new_v2(&principal, tenant).unwrap();
        AccountScopeSnapshot {
            auth_tenant_id: storage.auth_tenant_id.clone(),
            tenant_id: storage.auth_tenant_id,
            principal_key: storage.principal_key.clone(),
            storage_tenant_key: storage.storage_tenant_key,
            storage_user_key: storage.storage_user_key.clone(),
            hash_version: PRINCIPAL_HASH_VERSION_V2,
            user_id: "compat".to_owned(),
            user_hash: storage.storage_user_key,
            user_root: root.to_path_buf(),
        }
    }

    #[test]
    fn v2_key_separates_tenant_issuer_and_principal_kind() {
        let dir = tempdir().unwrap();
        let personal_a = scope(dir.path(), "tenant-a", "issuer-a", PrincipalKind::Personal);
        let personal_b = scope(dir.path(), "tenant-b", "issuer-a", PrincipalKind::Personal);
        let other_issuer = scope(dir.path(), "tenant-a", "issuer-b", PrincipalKind::Personal);
        let enterprise = scope(
            dir.path(),
            "tenant-a",
            "issuer-a",
            PrincipalKind::Enterprise,
        );
        let key = |value: &AccountScopeSnapshot| {
            CredentialLocator::for_scope(
                value,
                CredentialKind::ModelApiKey,
                "same-resource",
                "primary",
            )
            .unwrap()
            .keyring_key()
            .unwrap()
        };
        assert_ne!(key(&personal_a), key(&personal_b));
        assert_ne!(key(&personal_a), key(&other_issuer));
        assert_ne!(key(&personal_a), key(&enterprise));
    }

    #[test]
    fn registry_tracks_verified_migration_without_storing_secret() {
        let dir = tempdir().unwrap();
        let scope = scope(dir.path(), "tenant-a", "issuer-a", PrincipalKind::Personal);
        let registry = CredentialRegistry::for_scope(&scope).unwrap();
        let locator =
            CredentialLocator::for_scope(&scope, CredentialKind::Channel, "telegram", "bot")
                .unwrap();
        registry
            .mark_delete_pending(&locator, "legacy-channel-key", "0.6.0")
            .unwrap();

        let row = registry.find(&locator).unwrap().unwrap();
        assert_eq!(row.state, CredentialState::DeletePending);
        assert_eq!(row.legacy_key.as_deref(), Some("legacy-channel-key"));
        assert_eq!(row.delete_after_version.as_deref(), Some("0.6.0"));
        assert!(row.keyring_key.ends_with(":v2"));
    }

    #[test]
    fn registry_rejects_cross_scope_writes() {
        let dir = tempdir().unwrap();
        let first = scope(dir.path(), "tenant-a", "issuer-a", PrincipalKind::Personal);
        let second = scope(dir.path(), "tenant-b", "issuer-a", PrincipalKind::Personal);
        let registry = CredentialRegistry::for_scope(&first).unwrap();
        let locator =
            CredentialLocator::for_scope(&second, CredentialKind::Ssh, "profile", "password")
                .unwrap();
        assert!(matches!(
            registry.register_active(&locator),
            Err(SecurityError::Unauthorized(_))
        ));
    }

    #[test]
    fn legacy_physical_storage_key_cannot_be_used_as_v2_principal() {
        let dir = tempdir().unwrap();
        let mut legacy = scope(dir.path(), "tenant", "issuer", PrincipalKind::Personal);
        legacy.principal_key = "legacy_v1:0123456789abcdef".to_owned();
        assert!(CredentialRegistry::for_scope(&legacy).is_err());
    }

    #[test]
    fn legacy_gc_honors_release_grace_and_global_vault_dependency() {
        let dir = tempdir().unwrap();
        let scope = scope(dir.path(), "tenant", "issuer", PrincipalKind::Personal);
        let registry = CredentialRegistry::for_scope(&scope).unwrap();
        let plugin =
            CredentialLocator::for_scope(&scope, CredentialKind::Plugin, "plugin", "token")
                .unwrap();
        let vault =
            CredentialLocator::for_scope(&scope, CredentialKind::BrowserVault, "default", "master")
                .unwrap();
        registry
            .mark_delete_pending(&plugin, "legacy-plugin", "0.6.0")
            .unwrap();
        registry
            .mark_delete_pending(
                &vault,
                crate::security::keyring::ApiKeyStore::BROWSER_VAULT_KEY_ENTRY,
                "0.6.0",
            )
            .unwrap();
        let mut deleted = Vec::new();
        assert_eq!(
            registry
                .garbage_collect_with("0.5.9", true, |key| {
                    deleted.push(key.to_owned());
                    Ok(())
                })
                .unwrap(),
            0
        );
        assert_eq!(
            registry
                .garbage_collect_with("0.6.0", false, |key| {
                    deleted.push(key.to_owned());
                    Ok(())
                })
                .unwrap(),
            1
        );
        assert_eq!(deleted, vec!["legacy-plugin"]);
        assert_eq!(
            registry
                .garbage_collect_with("0.6.0", true, |key| {
                    deleted.push(key.to_owned());
                    Ok(())
                })
                .unwrap(),
            1
        );
        assert_eq!(
            deleted,
            vec![
                "legacy-plugin",
                crate::security::keyring::ApiKeyStore::BROWSER_VAULT_KEY_ENTRY
            ]
        );
    }
}
