use super::*;

#[test]
fn default_tenant_id_is_locked() {
    // 登录 session 已消费 JWT tenant；该常量仍是未登录/旧 SSH 槽的兼容值。
    assert_eq!(DEFAULT_TENANT_ID, "default");
}

#[test]
fn session_key_uses_tenant_user_session_layout() {
    assert_eq!(
        ApiKeyStore::session_key("tenant-a", "hash-abc"),
        "tenant-a:hash-abc:session"
    );
}

#[test]
fn ssh_secret_key_uses_tenant_user_slot_profile_layout() {
    assert_eq!(
        ApiKeyStore::legacy_ssh_secret_key("hash-abc", "ssh_password", "prof-1"),
        "default:hash-abc:ssh_password:prof-1"
    );
}

#[test]
fn session_prefix_includes_trailing_colon_for_safe_prefix_matching() {
    // Trailing ':' ensures `starts_with(prefix)` cannot accidentally match
    // a longer hash that starts with the same characters.
    assert_eq!(
        ApiKeyStore::session_prefix("tenant-a", "hash-abc"),
        "tenant-a:hash-abc:"
    );
    assert!(ApiKeyStore::session_prefix("tenant-a", "a").ends_with(':'));
}

#[test]
fn provider_list_key_is_stable() {
    // Pinning the provider-list key prevents accidental rename that would
    // orphan all stored API keys on next startup.
    assert_eq!(PROVIDER_LIST_KEY, "__providers__");
}

fn migration_locator() -> CredentialLocator {
    CredentialLocator {
        auth_tenant_id: "tenant".into(),
        principal_key: "p2_test".into(),
        kind: crate::security::credential_registry::CredentialKind::Plugin,
        resource_id: "plugin".into(),
        slot: "token".into(),
    }
}

#[test]
fn copy_verify_failure_never_deletes_or_mutates_legacy_source() {
    let locator = migration_locator();
    let legacy = "legacy-secret".to_owned();
    let error = copy_verify_secret(
        || Ok(Some(legacy.clone())),
        || Ok(None),
        |_| Err(SecurityError::Keyring("injected write failure".into())),
        &locator,
    )
    .expect_err("write failure must abort migration");
    assert!(matches!(error, SecurityError::Keyring(_)));
    assert_eq!(legacy, "legacy-secret");
}

#[test]
fn copy_verify_rejects_mismatched_readback() {
    let locator = migration_locator();
    let reads = std::cell::RefCell::new(vec![Some("corrupt".to_owned()), None]);
    let error = copy_verify_secret(
        || Ok(Some("legacy-secret".to_owned())),
        || Ok(reads.borrow_mut().pop().unwrap()),
        |_| Ok(()),
        &locator,
    )
    .expect_err("mismatched readback must fail closed");
    assert!(matches!(error, SecurityError::Keyring(_)));
}

#[test]
fn copy_verify_is_idempotent_when_target_already_matches() {
    let locator = migration_locator();
    let outcome = copy_verify_secret(
        || Ok(Some("same".to_owned())),
        || Ok(Some("same".to_owned())),
        |_| panic!("matching target must not be rewritten"),
        &locator,
    )
    .unwrap();
    assert_eq!(outcome, CredentialMigrationOutcome::AlreadyVerified);
}

#[test]
fn browser_vault_key_entry_name_is_stable() {
    assert_eq!(
        ApiKeyStore::BROWSER_VAULT_KEY_ENTRY,
        "browser_credential_vault_key"
    );
}
