//! 旧版物理 keyring 键的延迟回收：只删除已迁移且越过 `delete_after_version` 的条目。

use crate::security::error::SecurityError;
use crate::security::keyring::ApiKeyStore;

use super::{CredentialKind, CredentialRegistry, CredentialState};

impl CredentialRegistry {
    pub fn garbage_collect_legacy(
        &self,
        keyring: &ApiKeyStore,
        current_version: &str,
        allow_global_vault_delete: bool,
    ) -> Result<usize, SecurityError> {
        self.garbage_collect_with(current_version, allow_global_vault_delete, |key| {
            keyring.delete_raw(key)
        })
    }

    pub(super) fn garbage_collect_with(
        &self,
        current_version: &str,
        allow_global_vault_delete: bool,
        mut delete: impl FnMut(&str) -> Result<(), SecurityError>,
    ) -> Result<usize, SecurityError> {
        let current = semver::Version::parse(current_version).map_err(|error| {
            SecurityError::Validation(format!(
                "invalid current version for credential GC: {error}"
            ))
        })?;
        let rows = self.list_current_scope()?;
        let mut deleted = 0;
        for row in rows {
            if row.state != CredentialState::DeletePending {
                continue;
            }
            let Some(legacy_key) = row.legacy_key.as_deref() else {
                continue;
            };
            if row.locator.kind == CredentialKind::BrowserVault
                && legacy_key == crate::security::keyring::ApiKeyStore::BROWSER_VAULT_KEY_ENTRY
                && !allow_global_vault_delete
            {
                continue;
            }
            let Some(delete_after) = row.delete_after_version.as_deref() else {
                continue;
            };
            let threshold = semver::Version::parse(delete_after).map_err(|error| {
                SecurityError::Validation(format!(
                    "invalid delete_after_version in credential registry: {error}"
                ))
            })?;
            if current < threshold {
                continue;
            }
            delete(legacy_key)?;
            self.register_active(&row.locator)?;
            tracing::info!(
                credential_kind = row.locator.kind.as_str(),
                resource_hash = row.locator.resource_hash(),
                "garbage-collected legacy credential key"
            );
            deleted += 1;
        }
        Ok(deleted)
    }
}
