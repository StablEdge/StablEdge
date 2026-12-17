//! `AuthManager` 的账号/身份持久化回归（跨 ID 形态的作用域认领见 `identity_scope_tests`）。

use super::auth::*;
use crate::storage::db::open_system_db;
use tempfile::tempdir;

#[test]
fn auth_imports_legacy_json_to_system_db_preserving_user_id() {
    let dir = tempdir().unwrap();
    let cfg = dir.path();
    let password_hash = bcrypt::hash(DEFAULT_PASSWORD, bcrypt::DEFAULT_COST).unwrap();
    let legacy = AuthAccount {
        username: "admin".into(),
        password_hash: password_hash.clone(),
        user_id: "12345678-1234-1234-1234-123456789abc".into(),
    };
    std::fs::write(
        cfg.join(AUTH_FILE),
        serde_json::to_string_pretty(&legacy).unwrap(),
    )
    .unwrap();

    let auth = AuthManager::new(cfg.to_path_buf());
    auth.ensure_default_account().unwrap();
    assert_eq!(auth.get_user_id().unwrap(), legacy.user_id);

    let conn = open_system_db(cfg).unwrap();
    let got: (String, String, String) = conn
        .query_row(
            "SELECT username, password_hash, user_id FROM user WHERE user_id = ?1",
            [legacy.user_id.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(got.0, legacy.username);
    assert_eq!(got.1, password_hash);
    assert_eq!(got.2, legacy.user_id);
}

#[test]
fn device_id_imports_legacy_file_to_system_db() {
    let dir = tempdir().unwrap();
    let cfg = dir.path();
    std::fs::write(cfg.join(DEVICE_ID_FILE), "legacy-device\n").unwrap();

    assert_eq!(get_device_id(cfg), "legacy-device");

    let conn = open_system_db(cfg).unwrap();
    let got: String = conn
        .query_row("SELECT device_id FROM device", [], |row| row.get(0))
        .unwrap();
    assert_eq!(got, "legacy-device");
}

#[test]
fn active_identity_roundtrip_replaces_singleton() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    assert_eq!(auth.load_active_identity().unwrap(), None);

    auth.set_active_identity(
        "backend-user-a",
        "default",
        ScopeHints::default(),
        &|_, _| None,
    )
    .unwrap();
    let first = auth.load_active_identity().unwrap().unwrap();
    assert_eq!(first.backend_user_id, "backend-user-a");
    assert_eq!(first.tenant_id, "default");
    assert_eq!(first.scope_user_id, "backend-user-a");
    assert_eq!(first.scope_tenant_id, "default");

    auth.set_active_identity(
        "backend-user-b",
        "tenant-b",
        ScopeHints::default(),
        &|_, _| None,
    )
    .unwrap();
    let second = auth.load_active_identity().unwrap().unwrap();
    assert_eq!(second.backend_user_id, "backend-user-b");
    assert_eq!(second.tenant_id, "tenant-b");
    assert_eq!(user_id_to_hash("backend-user-b").len(), 16);
}

#[test]
fn verified_legacy_id_reuses_its_unique_existing_storage_scope() {
    let dir = tempdir().unwrap();
    let legacy_id = "412";
    let legacy_root = dir
        .path()
        .join("tenants")
        .join("default")
        .join("users")
        .join(user_id_to_hash(legacy_id));
    std::fs::create_dir_all(&legacy_root).unwrap();
    std::fs::write(
        legacy_root.join(crate::storage::db::USER_DB_FILE),
        b"existing-history",
    )
    .unwrap();

    let auth = AuthManager::new(dir.path().to_path_buf());
    let identity = auth
        .set_active_identity(
            "stable-user-uuid",
            "company-uuid",
            ScopeHints {
                legacy_backend_user_id: Some(legacy_id),
                username: None,
                ..ScopeHints::default()
            },
            &|_, _| None,
        )
        .unwrap();
    assert_eq!(identity.backend_user_id, "stable-user-uuid");
    assert_eq!(identity.tenant_id, "company-uuid");
    assert_eq!(identity.scope_user_id, legacy_id);
    assert_eq!(identity.scope_tenant_id, "default");

    auth.clear_active_identity().unwrap();
    let restored = auth
        .set_active_identity(
            "stable-user-uuid",
            "company-uuid",
            ScopeHints::default(),
            &|_, _| None,
        )
        .unwrap();
    assert_eq!(restored.scope_user_id, legacy_id);
    assert_eq!(restored.scope_tenant_id, "default");
}

#[test]
fn active_identity_rejects_unsafe_tenant_path() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    let err = auth
        .set_active_identity(
            "backend-user",
            "../other",
            ScopeHints::default(),
            &|_, _| None,
        )
        .unwrap_err();
    assert!(err.to_string().contains("unsafe path"));
    assert_eq!(auth.load_active_identity().unwrap(), None);
}

#[test]
fn v2_principal_freezes_an_existing_v1_physical_scope() {
    let dir = tempdir().unwrap();
    let legacy_id = "412";
    let legacy_hash = user_id_to_hash(legacy_id);
    let legacy_root = dir
        .path()
        .join("tenants")
        .join("default")
        .join("users")
        .join(&legacy_hash);
    std::fs::create_dir_all(&legacy_root).unwrap();
    std::fs::write(
        legacy_root.join(crate::storage::db::USER_DB_FILE),
        b"existing-history",
    )
    .unwrap();

    let auth = AuthManager::new(dir.path().to_path_buf());
    let identity = auth
        .set_active_identity(
            "stable-user-uuid",
            "company-a",
            ScopeHints {
                legacy_backend_user_id: Some(legacy_id),
                auth_issuer: Some("https://issuer.example"),
                principal_kind: Some(crate::security::principal::PrincipalKind::Enterprise),
                ..ScopeHints::default()
            },
            &|_, _| None,
        )
        .unwrap();

    assert_eq!(identity.hash_version, Some(1));
    assert_eq!(identity.storage_tenant_key.as_deref(), Some("default"));
    assert_eq!(
        identity.storage_user_key.as_deref(),
        Some(legacy_hash.as_str())
    );
}

#[test]
fn new_identity_uses_v2_physical_keys() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    let identity = auth
        .set_active_identity(
            "stable-user-uuid",
            "company-a",
            ScopeHints {
                auth_issuer: Some("https://issuer.example"),
                principal_kind: Some(crate::security::principal::PrincipalKind::Enterprise),
                ..ScopeHints::default()
            },
            &|_, _| None,
        )
        .unwrap();

    assert_eq!(identity.hash_version, Some(2));
    assert_eq!(identity.storage_tenant_key.as_deref(), Some("company-a"));
    assert_eq!(
        identity.storage_user_key.as_deref(),
        identity.principal_key.as_deref()
    );
}

#[test]
fn ambiguous_issuer_aliases_fail_closed_on_restart() {
    let dir = tempdir().unwrap();
    let auth = AuthManager::new(dir.path().to_path_buf());
    auth.set_active_identity(
        "shared-subject",
        "company-a",
        ScopeHints {
            auth_issuer: Some("issuer-a"),
            principal_kind: Some(crate::security::principal::PrincipalKind::Enterprise),
            ..ScopeHints::default()
        },
        &|_, _| None,
    )
    .unwrap();
    let conn = open_system_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO identity_scope_alias_v2 \
         (auth_issuer, stable_subject_id, principal_kind, auth_tenant_id, principal_key, \
          storage_tenant_key, storage_user_key, hash_version, linked_at) \
         VALUES ('issuer-b', 'shared-subject', 'enterprise', 'company-a', 'p2_other', \
                 'company-a', 'p2_other', 2, 't')",
        [],
    )
    .unwrap();

    let error = auth.load_active_identity().unwrap_err();
    assert!(error.to_string().contains("ambiguous identity v2 aliases"));
}
