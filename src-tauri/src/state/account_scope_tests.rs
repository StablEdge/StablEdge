use super::account_scope::{
    resolve_account_scope, resolve_startup_account_scope, AccountScope, AccountScopeSnapshot,
};
use super::paths::{
    claim_device_root_for_account, tenant_user_root, CLAIMED_BY_ACCOUNT, DEFAULT_TENANT_ID,
};
use crate::security::auth::{user_id_to_hash, ScopeHints, SessionUsernameLookup};
use crate::security::AuthManager;
use tempfile::tempdir;

const NO_KEYRING: SessionUsernameLookup<'static> = &|_, _| None;

#[test]
fn account_scope_phase_decodes_switching_and_fails_closed_for_unknown_values() {
    assert_eq!(
        super::AccountScopePhase::from_u8(super::AccountScopePhase::Idle as u8),
        super::AccountScopePhase::Idle
    );
    assert_eq!(
        super::AccountScopePhase::from_u8(super::AccountScopePhase::Switching as u8),
        super::AccountScopePhase::Switching
    );
    assert_eq!(
        super::AccountScopePhase::from_u8(u8::MAX),
        super::AccountScopePhase::WriteFrozen
    );
}

#[test]
fn scope_token_rejects_old_generation_after_a_to_b_to_a() {
    let mut snapshot = AccountScopeSnapshot {
        auth_tenant_id: "tenant-a".into(),
        tenant_id: "tenant-a".into(),
        principal_key: "p2_a".into(),
        storage_tenant_key: "tenant-a".into(),
        storage_user_key: "p2_a".into(),
        hash_version: 2,
        user_id: "user-a".into(),
        user_hash: "p2_a".into(),
        user_root: "a".into(),
    };
    let first_a = super::AccountScopeToken::from_snapshot(&snapshot, 1);
    snapshot.auth_tenant_id = "tenant-b".into();
    snapshot.principal_key = "p2_b".into();
    snapshot.storage_tenant_key = "tenant-b".into();
    snapshot.storage_user_key = "p2_b".into();
    assert!(!first_a.matches(&snapshot, 2));
    snapshot.auth_tenant_id = "tenant-a".into();
    snapshot.principal_key = "p2_a".into();
    snapshot.storage_tenant_key = "tenant-a".into();
    snapshot.storage_user_key = "p2_a".into();
    assert!(!first_a.matches(&snapshot, 3));
}

#[test]
fn first_backend_account_claims_device_root_once() {
    let dir = tempdir().unwrap();
    let source = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "device-hash");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::write(source.join("conversation.json"), b"data").unwrap();

    claim_device_root_for_account(
        dir.path(),
        DEFAULT_TENANT_ID,
        "device-hash",
        "account-a",
        "user-a",
    )
    .unwrap();

    let claimed = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "account-a");
    assert!(!source.exists());
    assert!(claimed.join("conversation.json").is_file());
    assert!(claimed.join(CLAIMED_BY_ACCOUNT).is_file());

    std::fs::create_dir_all(&source).unwrap();
    std::fs::write(source.join("new-old-data"), b"must-not-move").unwrap();
    claim_device_root_for_account(
        dir.path(),
        DEFAULT_TENANT_ID,
        "device-hash",
        "account-b",
        "user-b",
    )
    .unwrap();
    assert!(source.join("new-old-data").is_file());
    assert!(!tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "account-b").exists());
}

#[test]
fn claim_refuses_to_merge_two_non_empty_roots() {
    let dir = tempdir().unwrap();
    let source = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "device");
    let target = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "account");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(source.join("a"), b"a").unwrap();
    std::fs::write(target.join("b"), b"b").unwrap();

    let err =
        claim_device_root_for_account(dir.path(), DEFAULT_TENANT_ID, "device", "account", "user")
            .unwrap_err();
    assert!(err.contains("SCOPE_PATH_MIGRATION_FAILED"));
    assert!(source.join("a").is_file());
    assert!(target.join("b").is_file());
}

#[test]
fn claim_replaces_an_empty_account_root() {
    let dir = tempdir().unwrap();
    let source = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "device-empty-target");
    let target = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, "account-empty-target");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(source.join("history"), b"keep").unwrap();

    claim_device_root_for_account(
        dir.path(),
        DEFAULT_TENANT_ID,
        "device-empty-target",
        "account-empty-target",
        "user",
    )
    .unwrap();

    assert!(!source.exists());
    assert!(target.join("history").is_file());
    assert!(target.join(CLAIMED_BY_ACCOUNT).is_file());
}

#[test]
fn startup_scope_uses_persisted_backend_identity() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    auth.ensure_default_account().unwrap();
    let device_hash = user_id_to_hash(&auth.get_user_id().unwrap());
    let device_root = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, &device_hash);
    std::fs::create_dir_all(&device_root).unwrap();
    std::fs::write(device_root.join("history"), b"owned").unwrap();
    auth.set_active_identity(
        "backend-user",
        DEFAULT_TENANT_ID,
        ScopeHints::default(),
        NO_KEYRING,
    )
    .unwrap();

    let scope = resolve_startup_account_scope(&auth, dir.path()).unwrap();

    assert_eq!(scope.user_id, "backend-user");
    assert_eq!(scope.tenant_id, DEFAULT_TENANT_ID);
    assert_eq!(scope.user_hash, user_id_to_hash("backend-user"));
    assert!(scope.user_root.join("history").is_file());
    assert!(scope.user_root.join(CLAIMED_BY_ACCOUNT).is_file());
}

#[test]
fn shared_account_scope_replaces_identity_and_root_as_one_snapshot() {
    let scope = AccountScope::new(AccountScopeSnapshot {
        auth_tenant_id: "tenant-a".into(),
        tenant_id: "tenant-a".into(),
        principal_key: "p-a".into(),
        storage_tenant_key: "tenant-a".into(),
        storage_user_key: "hash-a".into(),
        hash_version: 1,
        user_id: "user-a".into(),
        user_hash: "hash-a".into(),
        user_root: "root-a".into(),
    });
    let previous = scope.replace(AccountScopeSnapshot {
        auth_tenant_id: "tenant-b".into(),
        tenant_id: "tenant-b".into(),
        principal_key: "p-b".into(),
        storage_tenant_key: "tenant-b".into(),
        storage_user_key: "hash-b".into(),
        hash_version: 1,
        user_id: "user-b".into(),
        user_hash: "hash-b".into(),
        user_root: "root-b".into(),
    });

    assert_eq!(previous.user_id, "user-a");
    let current = scope.snapshot();
    assert_eq!(current.tenant_id, "tenant-b");
    assert_eq!(current.user_id, "user-b");
    assert_eq!(current.user_root, std::path::PathBuf::from("root-b"));
    assert_eq!(scope.user_root(), std::path::PathBuf::from("root-b"));
    assert_eq!(
        scope.conversations_dir(),
        std::path::PathBuf::from("root-b").join(super::paths::CONVERSATIONS)
    );
}

#[test]
fn clear_identity_resolves_back_to_device_scope() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    auth.ensure_default_account().unwrap();
    let device_id = auth.get_user_id().unwrap();
    auth.set_active_identity(
        "backend-user",
        "tenant-b",
        ScopeHints::default(),
        NO_KEYRING,
    )
    .unwrap();
    auth.clear_active_identity().unwrap();

    let scope = resolve_account_scope(&auth, dir.path(), None).unwrap();
    assert_eq!(scope.tenant_id, DEFAULT_TENANT_ID);
    assert_eq!(scope.user_id, device_id);
    assert_eq!(scope.user_hash, user_id_to_hash(&device_id));
}

#[test]
fn transition_preview_does_not_move_device_data_before_teardown() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    auth.ensure_default_account().unwrap();
    let device_hash = user_id_to_hash(&auth.get_user_id().unwrap());
    let device_root = tenant_user_root(dir.path(), DEFAULT_TENANT_ID, &device_hash);
    std::fs::create_dir_all(&device_root).unwrap();
    std::fs::write(device_root.join("live-data"), b"old-scope").unwrap();

    let identity = auth
        .set_active_identity(
            "backend-user",
            DEFAULT_TENANT_ID,
            ScopeHints::default(),
            NO_KEYRING,
        )
        .unwrap();
    let preview = resolve_account_scope(&auth, dir.path(), Some(&identity)).unwrap();

    assert!(device_root.join("live-data").is_file());
    assert!(!preview.user_root.exists());
}
