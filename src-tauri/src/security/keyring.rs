use crate::security::credential_registry::{CredentialLocator, CredentialMigrationOutcome};
use crate::security::error::SecurityError;
use base64::Engine;

mod backend;
#[cfg(test)]
mod memory;
mod mobile_secret;
mod plugin_secret;
mod raw;
mod session;

#[cfg(windows)]
pub(crate) use backend::remove_credential_files;
pub(crate) use backend::{credential_backend, unsaved_session, CredentialBackend};
pub use session::AuthSession;

const PROVIDER_LIST_KEY: &str = "__providers__";
static VAULT_KEY_CREATE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
pub type ScopedVaultKey = (String, [u8; 32], Option<[u8; 32]>);

/// P2-4 多租户占位常量。P11 启动时替换为 JWT claim 真值。
const DEFAULT_TENANT_ID: &str = "default";

pub struct ApiKeyStore {
    pub(crate) service_name: String,
    /// 测试专用内存钥匙串：设置后所有原始读写都走内存，不碰系统钥匙串。
    #[cfg(test)]
    memory: Option<memory::MemorySecrets>,
}

impl ApiKeyStore {
    pub fn new(service_name: String) -> Self {
        Self {
            service_name,
            #[cfg(test)]
            memory: None,
        }
    }

    pub fn store_v2_secret(
        &self,
        locator: &CredentialLocator,
        secret: &str,
    ) -> Result<(), SecurityError> {
        let key = locator.keyring_key()?;
        self.write_raw(&key, secret)?;
        tracing::info!(
            credential_kind = locator.kind.as_str(),
            resource_hash = locator.resource_hash(),
            "stored scoped v2 credential"
        );
        Ok(())
    }

    pub fn load_v2_secret(
        &self,
        locator: &CredentialLocator,
    ) -> Result<Option<String>, SecurityError> {
        self.read_raw(&locator.keyring_key()?)
    }

    pub fn delete_v2_secret(&self, locator: &CredentialLocator) -> Result<(), SecurityError> {
        self.delete_raw(&locator.keyring_key()?)
    }

    pub fn copy_verify_v2(
        &self,
        locator: &CredentialLocator,
        legacy_key: &str,
    ) -> Result<CredentialMigrationOutcome, SecurityError> {
        copy_verify_secret(
            || self.read_raw(legacy_key),
            || self.load_v2_secret(locator),
            |secret| self.store_v2_secret(locator, secret),
            locator,
        )
    }

    // ── API Key 域（既有） ──────────────────────────────────────

    pub fn list_providers(&self) -> Result<Vec<String>, SecurityError> {
        let entry = keyring::Entry::new(&self.service_name, PROVIDER_LIST_KEY)
            .map_err(|e| SecurityError::Keyring(e.to_string()))?;
        match entry.get_password() {
            Ok(list) => Ok(list
                .split(',')
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .collect()),
            Err(_) => Ok(Vec::new()),
        }
    }

    // ── 密码保管箱主密钥域（commands::browser_credential） ──────
    /// 密码保管箱 AES-256-GCM 主密钥在 keyring 中的条目名。
    pub(crate) const BROWSER_VAULT_KEY_ENTRY: &str = "browser_credential_vault_key";

    pub fn get_or_create_scoped_browser_vault_key(
        &self,
        scope: &crate::state::AccountScopeSnapshot,
    ) -> Result<ScopedVaultKey, SecurityError> {
        let _create_guard = VAULT_KEY_CREATE_LOCK
            .lock()
            .map_err(|_| SecurityError::Keyring("vault key creation lock poisoned".to_owned()))?;
        let registry = crate::security::credential_registry::CredentialRegistry::for_scope(scope)?;
        let locator = CredentialLocator::for_scope(
            scope,
            crate::security::credential_registry::CredentialKind::BrowserVault,
            "default",
            "master",
        )?;
        let key_id = locator.keyring_key()?;
        let key = match self.load_v2_secret(&locator)? {
            Some(encoded) => decode_key(&encoded)?,
            None => {
                use rand::RngCore;
                let mut generated = [0u8; 32];
                rand::rngs::OsRng.fill_bytes(&mut generated);
                let encoded = base64::engine::general_purpose::STANDARD.encode(generated);
                registry.store_secret(
                    self,
                    &locator,
                    &encoded,
                    None,
                    crate::security::credential_registry::LEGACY_KEY_GC_MIN_VERSION,
                )?;
                generated
            }
        };
        if registry.find(&locator)?.is_none() {
            registry.register_active(&locator)?;
        }
        let legacy = self
            .read_raw(Self::BROWSER_VAULT_KEY_ENTRY)?
            .map(|encoded| decode_key(&encoded))
            .transpose()?;
        Ok((key_id, key, legacy))
    }

    // ── 旧企业 Skill 协议遗留槽（enterprise_skills::legacy_cleanup） ──
    /// 删除一个已废弃协议留下的 keyring 条目（幂等：不存在不报错）。
    ///
    /// 只删不读：旧 RSA / member key 材料不得回到应用层。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn delete_legacy_entry(&self, entry_name: &str) -> Result<(), SecurityError> {
        let entry = keyring::Entry::new(&self.service_name, entry_name)
            .map_err(|e| SecurityError::Keyring(e.to_string()))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(SecurityError::Keyring(e.to_string())),
        }
    }

    // ── SSH 凭据域（remote/ 模块） ──────────────────────────────

    /// 组装 SSH 凭据 keyring user 字段：`<tenant_id>:<user_hash>:<slot>:<profile_id>`。
    ///
    /// 沿用既有用户隔离布局（与 `session_key` 同口径）；`slot` 由调用方传入
    /// `remote/constants.rs` 的具名槽常量（`ssh_password` / `ssh_passphrase`），
    /// 保证"重置应用"可按 `<tenant>:<hash>:` 前缀清理，P11 换 tenant 真值零改动。
    fn legacy_ssh_secret_key(user_hash: &str, slot: &str, profile_id: &str) -> String {
        format!("{DEFAULT_TENANT_ID}:{user_hash}:{slot}:{profile_id}")
    }

    pub fn store_scoped_ssh_secret(
        &self,
        scope: &crate::state::AccountScopeSnapshot,
        slot: &str,
        profile_id: &str,
        secret: &str,
    ) -> Result<(), SecurityError> {
        let registry = crate::security::credential_registry::CredentialRegistry::for_scope(scope)?;
        let locator = CredentialLocator::for_scope(
            scope,
            crate::security::credential_registry::CredentialKind::Ssh,
            profile_id,
            slot,
        )?;
        let legacy = (scope.auth_tenant_id == "local")
            .then(|| Self::legacy_ssh_secret_key(&scope.storage_user_key, slot, profile_id));
        registry.store_secret(
            self,
            &locator,
            secret,
            legacy.as_deref(),
            crate::security::credential_registry::LEGACY_KEY_GC_MIN_VERSION,
        )
    }

    pub fn load_scoped_ssh_secret(
        &self,
        scope: &crate::state::AccountScopeSnapshot,
        slot: &str,
        profile_id: &str,
    ) -> Result<Option<String>, SecurityError> {
        let registry = crate::security::credential_registry::CredentialRegistry::for_scope(scope)?;
        let locator = CredentialLocator::for_scope(
            scope,
            crate::security::credential_registry::CredentialKind::Ssh,
            profile_id,
            slot,
        )?;
        let legacy = if scope.auth_tenant_id == "local" {
            vec![Self::legacy_ssh_secret_key(
                &scope.storage_user_key,
                slot,
                profile_id,
            )]
        } else {
            Vec::new()
        };
        registry.load_with_legacy(
            self,
            &locator,
            &legacy,
            crate::security::credential_registry::LEGACY_KEY_GC_MIN_VERSION,
        )
    }

    pub fn delete_scoped_ssh_secret(
        &self,
        scope: &crate::state::AccountScopeSnapshot,
        slot: &str,
        profile_id: &str,
    ) -> Result<(), SecurityError> {
        let registry = crate::security::credential_registry::CredentialRegistry::for_scope(scope)?;
        let locator = CredentialLocator::for_scope(
            scope,
            crate::security::credential_registry::CredentialKind::Ssh,
            profile_id,
            slot,
        )?;
        let legacy = if scope.auth_tenant_id == "local" {
            vec![Self::legacy_ssh_secret_key(
                &scope.storage_user_key,
                slot,
                profile_id,
            )]
        } else {
            Vec::new()
        };
        registry.delete_secret(self, &locator, &legacy)
    }

    /// 删除该用户名下**所有** slot 的 keyring 条目。
    ///
    /// 本切片只有 `session` 一个 slot，但按前缀语义实现——P11 扩展多 slot
    /// 时调用方零改动。当前实现枚举已知 slot 名列表（`["session"]`）拼接
    /// 删除；`keyring` crate 不支持真正的前缀搜索，故采用穷举策略。
    pub fn delete_auth_sessions(
        &self,
        tenant_id: &str,
        user_hash: &str,
    ) -> Result<(), SecurityError> {
        let _prefix = Self::session_prefix(tenant_id, user_hash);
        let slots = ["session"];
        for slot in &slots {
            let key = format!("{tenant_id}:{user_hash}:{slot}");
            let entry = keyring::Entry::new(&self.service_name, &key)
                .map_err(|e| SecurityError::Keyring(e.to_string()))?;
            match entry.delete_credential() {
                Ok(()) => {}
                Err(keyring::Error::NoEntry) => {}
                Err(e) => return Err(SecurityError::Keyring(e.to_string())),
            }
        }
        tracing::info!("Cleared auth sessions for user_hash prefix");
        Ok(())
    }
}

fn decode_key(encoded: &str) -> Result<[u8; 32], SecurityError> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|error| SecurityError::Keyring(format!("decode vault key: {error}")))?;
    bytes.try_into().map_err(|_| {
        SecurityError::Keyring("vault key length mismatch (expected 32 bytes)".to_owned())
    })
}

fn copy_verify_secret(
    read_legacy: impl FnOnce() -> Result<Option<String>, SecurityError>,
    mut read_target: impl FnMut() -> Result<Option<String>, SecurityError>,
    write_target: impl FnOnce(&str) -> Result<(), SecurityError>,
    locator: &CredentialLocator,
) -> Result<CredentialMigrationOutcome, SecurityError> {
    let Some(legacy_secret) = read_legacy()? else {
        return Ok(CredentialMigrationOutcome::SourceMissing);
    };
    if let Some(existing) = read_target()? {
        if existing == legacy_secret {
            return Ok(CredentialMigrationOutcome::AlreadyVerified);
        }
        return Err(SecurityError::Conflict(format!(
            "v2 credential already exists with different content: kind={} resource_hash={}",
            locator.kind.as_str(),
            locator.resource_hash()
        )));
    }
    write_target(&legacy_secret)?;
    if read_target()?.as_deref() != Some(legacy_secret.as_str()) {
        return Err(SecurityError::Keyring(format!(
            "v2 credential verification failed: kind={} resource_hash={}",
            locator.kind.as_str(),
            locator.resource_hash()
        )));
    }
    Ok(CredentialMigrationOutcome::Migrated)
}

#[cfg(test)]
mod tests;
