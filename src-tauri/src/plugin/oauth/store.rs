use super::*;

pub(super) struct KeyringPluginOAuthStore {
    pub(super) keyring: Arc<ApiKeyStore>,
}

impl PluginOAuthStore for KeyringPluginOAuthStore {
    fn load(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
    ) -> Result<Option<String>, String> {
        let registry = CredentialRegistry::for_scope(scope).map_err(|error| error.to_string())?;
        let locator = CredentialLocator::for_scope(scope, CredentialKind::OAuth, plugin_id, slot)
            .map_err(|error| error.to_string())?;
        let legacy = if scope.auth_tenant_id == "local" {
            vec![format!(
                "{}:{}:plugin:{plugin_id}:{slot}",
                scope.tenant_id, scope.user_hash
            )]
        } else {
            Vec::new()
        };
        registry
            .load_with_legacy(&self.keyring, &locator, &legacy, LEGACY_KEY_GC_MIN_VERSION)
            .map_err(|error| error.to_string())
    }

    fn store(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
        value: &str,
    ) -> Result<(), String> {
        let registry = CredentialRegistry::for_scope(scope).map_err(|error| error.to_string())?;
        let locator = CredentialLocator::for_scope(scope, CredentialKind::OAuth, plugin_id, slot)
            .map_err(|error| error.to_string())?;
        let legacy = (scope.auth_tenant_id == "local").then(|| {
            format!(
                "{}:{}:plugin:{plugin_id}:{slot}",
                scope.tenant_id, scope.user_hash
            )
        });
        registry
            .store_secret(
                &self.keyring,
                &locator,
                value,
                legacy.as_deref(),
                LEGACY_KEY_GC_MIN_VERSION,
            )
            .map_err(|error| error.to_string())
    }

    fn delete(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
    ) -> Result<(), String> {
        let registry = CredentialRegistry::for_scope(scope).map_err(|error| error.to_string())?;
        let locator = CredentialLocator::for_scope(scope, CredentialKind::OAuth, plugin_id, slot)
            .map_err(|error| error.to_string())?;
        let legacy = if scope.auth_tenant_id == "local" {
            vec![format!(
                "{}:{}:plugin:{plugin_id}:{slot}",
                scope.tenant_id, scope.user_hash
            )]
        } else {
            Vec::new()
        };
        registry
            .delete_secret(&self.keyring, &locator, &legacy)
            .map_err(|error| error.to_string())
    }
}
