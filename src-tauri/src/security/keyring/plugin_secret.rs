//! 插件运行时凭据域（ai_runtime 远程端点）：v2 按账号作用域登记，本地账号兼容读取旧键。

use crate::security::credential_registry::CredentialLocator;
use crate::security::error::SecurityError;

use super::ApiKeyStore;

impl ApiKeyStore {
    fn scoped_plugin_secret_key(
        tenant_id: &str,
        user_hash: &str,
        plugin_id: &str,
        slot: &str,
    ) -> String {
        format!("{tenant_id}:{user_hash}:plugin:{plugin_id}:{slot}")
    }

    pub fn store_v2_plugin_secret(
        &self,
        scope: &crate::state::AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
        secret: &str,
    ) -> Result<(), SecurityError> {
        let registry = crate::security::credential_registry::CredentialRegistry::for_scope(scope)?;
        let locator = CredentialLocator::for_scope(
            scope,
            crate::security::credential_registry::CredentialKind::Plugin,
            plugin_id,
            slot,
        )?;
        let legacy = (scope.auth_tenant_id == "local").then(|| {
            Self::scoped_plugin_secret_key(&scope.tenant_id, &scope.user_hash, plugin_id, slot)
        });
        registry.store_secret(
            self,
            &locator,
            secret,
            legacy.as_deref(),
            crate::security::credential_registry::LEGACY_KEY_GC_MIN_VERSION,
        )
    }

    pub fn load_v2_plugin_secret(
        &self,
        scope: &crate::state::AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
    ) -> Result<Option<String>, SecurityError> {
        let registry = crate::security::credential_registry::CredentialRegistry::for_scope(scope)?;
        let locator = CredentialLocator::for_scope(
            scope,
            crate::security::credential_registry::CredentialKind::Plugin,
            plugin_id,
            slot,
        )?;
        let legacy = if scope.auth_tenant_id == "local" {
            vec![Self::scoped_plugin_secret_key(
                &scope.tenant_id,
                &scope.user_hash,
                plugin_id,
                slot,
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

    pub fn delete_v2_plugin_secret(
        &self,
        scope: &crate::state::AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
    ) -> Result<(), SecurityError> {
        let registry = crate::security::credential_registry::CredentialRegistry::for_scope(scope)?;
        let locator = CredentialLocator::for_scope(
            scope,
            crate::security::credential_registry::CredentialKind::Plugin,
            plugin_id,
            slot,
        )?;
        let legacy = if scope.auth_tenant_id == "local" {
            vec![Self::scoped_plugin_secret_key(
                &scope.tenant_id,
                &scope.user_hash,
                plugin_id,
                slot,
            )]
        } else {
            Vec::new()
        };
        registry.delete_secret(self, &locator, &legacy)
    }
}
