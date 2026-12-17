//! 可用性以钥匙串为准：注册表缺行时 list 在当前作用域自动补登记，跨作用域不补。
use super::*;
use crate::security::principal::{
    stable_principal, PrincipalKind, StorageScopeKey, PRINCIPAL_HASH_VERSION_V2,
};
use std::path::Path;

const NAME: &str = "SE_AVAIL_KEY";

fn scope(root: &Path, tenant: &str, subject: &str) -> AccountScopeSnapshot {
    let principal =
        stable_principal("issuer-secret-env", subject, PrincipalKind::Enterprise).unwrap();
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

fn drop_registry_row(store: &SecretEnvStore<'_>, name: &str) {
    let locator = store.locator(name).unwrap();
    crate::storage::db::open_user_db(&store.scope.user_root)
        .unwrap()
        .execute(
            "DELETE FROM credential_registry
             WHERE auth_tenant_id=?1 AND principal_key=?2 AND credential_kind=?3
               AND resource_id=?4 AND slot=?5",
            rusqlite::params![
                locator.auth_tenant_id,
                locator.principal_key,
                locator.kind.as_str(),
                locator.resource_id,
                locator.slot
            ],
        )
        .unwrap();
    assert!(store.registry.find(&locator).unwrap().is_none());
}

#[test]
fn keychain_value_without_registry_row_is_available_and_reregistered() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "tenant-a", "user-a");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    store
        .set(&[(NAME.to_owned(), "test-value".to_owned())], "")
        .unwrap();
    drop_registry_row(&store, NAME);

    let listed = store.list().unwrap();
    assert_eq!(listed.len(), 1);
    assert!(listed[0].available);
    let row = store
        .registry
        .find(&store.locator(NAME).unwrap())
        .unwrap()
        .expect("registry row restored");
    assert_eq!(row.state, CredentialState::Active);
    // list 与 resolve 同口径：可用就能注入。
    assert!(store.resolve(&[NAME.to_owned()]).is_ok());
}

#[test]
fn needs_reauth_row_with_keychain_value_is_promoted_to_active() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "tenant-a", "user-a");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    store
        .set(&[(NAME.to_owned(), "test-value".to_owned())], "")
        .unwrap();
    let locator = store.locator(NAME).unwrap();
    store.registry.mark_needs_reauth(&locator, None).unwrap();

    assert!(store.list().unwrap()[0].available);
    assert_eq!(
        store.registry.find(&locator).unwrap().unwrap().state,
        CredentialState::Active
    );
}

#[test]
fn other_scope_entries_are_never_reregistered() {
    let dir = tempfile::tempdir().unwrap();
    let keyring = ApiKeyStore::in_memory();
    let owner = scope(dir.path(), "tenant-a", "user-a");
    let owner_store = SecretEnvStore::new(&keyring, &owner).unwrap();
    owner_store
        .set(&[(NAME.to_owned(), "test-value".to_owned())], "")
        .unwrap();

    // 同一个索引文件、同一个钥匙串，换公司或换用户都看不到这份值，也不补登记。
    for other in [
        scope(dir.path(), "tenant-b", "user-a"),
        scope(dir.path(), "tenant-a", "user-b"),
    ] {
        let store = SecretEnvStore::new(&keyring, &other).unwrap();
        let listed = store.list().unwrap();
        assert_eq!(listed.len(), 1);
        assert!(!listed[0].available);
        let locator = store.locator(NAME).unwrap();
        assert!(!keyring.has_raw_entry(&locator.keyring_key().unwrap()));
        assert!(store.registry.find(&locator).unwrap().is_none());
        assert!(store.resolve(&[NAME.to_owned()]).is_err());
    }
}

#[test]
fn index_entry_without_keychain_value_stays_unavailable_and_unregistered() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "tenant-a", "user-a");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    store
        .set(&[(NAME.to_owned(), "test-value".to_owned())], "")
        .unwrap();
    let locator = store.locator(NAME).unwrap();
    store
        .registry
        .delete_secret(&keyring, &locator, &[])
        .unwrap();

    assert!(!store.list().unwrap()[0].available);
    assert!(store.registry.find(&locator).unwrap().is_none());
}
