//! Reset 二次确认、错误码与 CredentialRegistry 清理回归。

use super::*;

#[test]
fn confirm_phrase_literal_is_locked() {
    assert_eq!(CONFIRM_PHRASE, "RESET-USER-DATA");
}

#[test]
fn error_code_literals_are_locked() {
    assert_eq!(codes::RESET_OP_FAILED, "STORAGE_RESET_OP_FAILED");
    assert_eq!(
        codes::RESET_CONFIRM_REJECTED,
        "STORAGE_RESET_CONFIRM_REJECTED"
    );
    assert_eq!(codes::RESET_PLAN_STALE, "STORAGE_RESET_PLAN_STALE");
    assert_eq!(codes::RESET_INTERRUPTED, "STORAGE_RESET_INTERRUPTED");
    assert_eq!(codes::RESET_PARTIAL, "STORAGE_RESET_PARTIAL");
}

#[test]
fn registry_keyring_cleanup_is_idempotent_after_mid_batch_failure() {
    use crate::security::credential_registry::{
        CredentialKind, CredentialLocator, CredentialRegistry,
    };
    use crate::state::AccountScopeSnapshot;
    use std::collections::HashSet;

    let dir = tempfile::tempdir().unwrap();
    let scope = AccountScopeSnapshot {
        auth_tenant_id: "tenant".into(),
        tenant_id: "tenant".into(),
        principal_key: "p2_reset_test".into(),
        storage_tenant_key: "tenant".into(),
        storage_user_key: "p2_reset_test".into(),
        hash_version: 2,
        user_id: "user".into(),
        user_hash: "p2_reset_test".into(),
        user_root: dir.path().to_path_buf(),
    };
    let registry = CredentialRegistry::for_scope(&scope).unwrap();
    let active =
        CredentialLocator::for_scope(&scope, CredentialKind::Plugin, "a", "token").unwrap();
    registry.register_active(&active).unwrap();
    let migrated =
        CredentialLocator::for_scope(&scope, CredentialKind::Plugin, "b", "token").unwrap();
    registry
        .mark_delete_pending(&migrated, "legacy-plugin-b", "0.6.0")
        .unwrap();
    let browser =
        CredentialLocator::for_scope(&scope, CredentialKind::BrowserVault, "default", "master")
            .unwrap();
    registry
        .mark_delete_pending(
            &browser,
            crate::security::keyring::ApiKeyStore::BROWSER_VAULT_KEY_ENTRY,
            "0.6.0",
        )
        .unwrap();

    let mut keys = registry
        .list_current_scope()
        .unwrap()
        .into_iter()
        .map(|row| row.keyring_key)
        .collect::<HashSet<_>>();
    keys.insert("legacy-plugin-b".to_owned());
    let mut remaining = keys.clone();
    let mut injected = false;
    let first = clear_registered_credentials(&registry, |key| {
        if key == "legacy-plugin-b" && !injected {
            injected = true;
            return Err(crate::security::error::SecurityError::Keyring(
                "injected".into(),
            ));
        }
        remaining.remove(key);
        Ok(())
    });
    assert!(first.is_err());
    assert!(!remaining.is_empty());

    let cleared = clear_registered_credentials(&registry, |key| {
        remaining.remove(key);
        Ok(())
    })
    .unwrap();
    assert_eq!(cleared, 4);
    assert!(remaining.is_empty());
}

#[test]
fn registry_keyring_cleanup_preserves_global_browser_vault_legacy_key() {
    use crate::security::credential_registry::{
        CredentialKind, CredentialLocator, CredentialRegistry,
    };
    use crate::state::AccountScopeSnapshot;

    let dir = tempfile::tempdir().unwrap();
    let scope = AccountScopeSnapshot {
        auth_tenant_id: "tenant".into(),
        tenant_id: "tenant".into(),
        principal_key: "p2_reset_browser".into(),
        storage_tenant_key: "tenant".into(),
        storage_user_key: "p2_reset_browser".into(),
        hash_version: 2,
        user_id: "user".into(),
        user_hash: "p2_reset_browser".into(),
        user_root: dir.path().to_path_buf(),
    };
    let registry = CredentialRegistry::for_scope(&scope).unwrap();
    let browser =
        CredentialLocator::for_scope(&scope, CredentialKind::BrowserVault, "default", "master")
            .unwrap();
    registry
        .mark_delete_pending(
            &browser,
            crate::security::keyring::ApiKeyStore::BROWSER_VAULT_KEY_ENTRY,
            "0.6.0",
        )
        .unwrap();

    let mut deleted = Vec::new();
    let cleared = clear_registered_credentials(&registry, |key| {
        deleted.push(key.to_owned());
        Ok(())
    })
    .unwrap();

    assert_eq!(cleared, 1);
    assert_eq!(deleted, vec![browser.keyring_key().unwrap()]);
    assert!(!deleted
        .iter()
        .any(|key| { key == crate::security::keyring::ApiKeyStore::BROWSER_VAULT_KEY_ENTRY }));
}
