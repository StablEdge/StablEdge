//! 命名分组的读写规则：上限整批拒绝、大小写不敏感重名、移动 / 改名 / 解散不动值、
//! `secret_group` 展开。只用 tempfile user.db 与内存钥匙串。

use super::super::{SecretEnvStore, MAX_INJECT, SECRET_ENV_GROUP_MAX};
use super::{codes, GROUP_SOURCE_REQUEST};
use crate::security::keyring::ApiKeyStore;
use crate::security::principal::{
    stable_principal, PrincipalKind, StorageScopeKey, PRINCIPAL_HASH_VERSION_V2,
};
use crate::state::AccountScopeSnapshot;
use std::path::Path;

pub(super) fn scope(root: &Path, subject: &str) -> AccountScopeSnapshot {
    let principal =
        stable_principal("issuer-secret-group", subject, PrincipalKind::Personal).unwrap();
    let storage = StorageScopeKey::for_new_v2(&principal, "tenant-secret-group").unwrap();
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

fn items(prefix: &str, count: usize) -> Vec<(String, String)> {
    (0..count)
        .map(|index| {
            (
                format!("{prefix}_{index}"),
                format!("value-{prefix}-{index}"),
            )
        })
        .collect()
}

fn names(items: &[(String, String)]) -> Vec<String> {
    items.iter().map(|(name, _)| name.clone()).collect()
}

fn put(store: &SecretEnvStore<'_>, items: &[(String, String)], group: &str) {
    store
        .set_in_group(items, "", Some(group), GROUP_SOURCE_REQUEST)
        .unwrap();
}

#[test]
fn full_group_rejects_the_whole_batch_and_writes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "full");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    let full = items("SE_FULL", SECRET_ENV_GROUP_MAX);
    put(&store, &full, "OSS");

    let extra = items("SE_EXTRA", 1);
    let error = store
        .set_in_group(&extra, "", Some("oss"), GROUP_SOURCE_REQUEST)
        .unwrap_err()
        .to_string();
    assert!(error.contains(codes::SECRET_ENV_GROUP_FULL), "{error}");
    assert!(!store
        .list()
        .unwrap()
        .iter()
        .any(|entry| entry.name == "SE_EXTRA_0"));
    assert!(store.resolve(&names(&extra)).is_err(), "钥匙串不应写入");
    assert_eq!(
        store.groups().unwrap()[0].members.len(),
        SECRET_ENV_GROUP_MAX
    );

    // 覆盖组里已有的变量不占新名额。
    put(&store, &full[..1], "OSS");
    store
        .move_to_group(&["SE_FULL_0".to_owned()], Some("OSS"))
        .unwrap();
}

#[test]
fn concurrent_appends_into_the_last_slot_admit_exactly_one() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "concurrent");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    put(&store, &items("SE_BASE", SECRET_ENV_GROUP_MAX - 1), "DB");

    let results: Vec<bool> = std::thread::scope(|threads| {
        let handles: Vec<_> = (0..4)
            .map(|index| {
                let (keyring, scope) = (&keyring, &scope);
                threads.spawn(move || {
                    let store = SecretEnvStore::new(keyring, scope).unwrap();
                    store
                        .set_in_group(
                            &items(&format!("SE_RACE{index}"), 1),
                            "",
                            Some("db"),
                            GROUP_SOURCE_REQUEST,
                        )
                        .is_ok()
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect()
    });
    assert_eq!(results.iter().filter(|ok| **ok).count(), 1, "{results:?}");
    let groups = store.groups().unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].members.len(), SECRET_ENV_GROUP_MAX);
    assert_eq!(store.list().unwrap().len(), SECRET_ENV_GROUP_MAX);
}

#[test]
fn group_names_are_unique_ignoring_case_and_validated() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "names");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    put(&store, &items("SE_A", 1), "Oss");
    put(&store, &items("SE_B", 1), "  OSS ");
    put(&store, &items("SE_C", 1), "数据库");
    let groups = store.groups().unwrap();
    assert_eq!(groups.len(), 2);
    let oss = groups.iter().find(|group| group.name == "Oss").unwrap();
    assert_eq!(oss.members, ["SE_A_0", "SE_B_0"]);

    let db = groups.iter().find(|group| group.name == "数据库").unwrap();
    let error = store.rename_group(&db.id, "oSS").unwrap_err().to_string();
    assert!(
        error.contains(codes::SECRET_ENV_GROUP_NAME_TAKEN),
        "{error}"
    );
    store.rename_group(&oss.id, "OSS").unwrap();
    for bad in ["", "   ", "a\u{7}b", &"组".repeat(65)] {
        let error = store.rename_group(&oss.id, bad).unwrap_err().to_string();
        assert!(
            error.contains(codes::SECRET_ENV_GROUP_NAME_INVALID),
            "{bad:?}: {error}"
        );
    }
    store.rename_group(&oss.id, &"组".repeat(64)).unwrap();
    let error = store.rename_group("missing", "X").unwrap_err().to_string();
    assert!(error.contains(codes::SECRET_ENV_GROUP_NOT_FOUND), "{error}");
}

#[test]
fn move_rename_and_dissolve_keep_every_value() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "move");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    let pair = items("SE_PAIR", 2);
    put(&store, &pair, "A");
    let all = names(&pair);

    // 一个变量最多属于一个组：移入 B 就离开 A。
    store.move_to_group(&all[1..], Some("B")).unwrap();
    let listed = store.list().unwrap();
    assert_eq!(listed[0].group.as_deref(), Some("A"));
    assert_eq!(listed[1].group.as_deref(), Some("B"));

    // A 的最后一个成员移到未分组，A 自动删除。
    store.move_to_group(&all[..1], None).unwrap();
    let groups = store.groups().unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].name, "B");
    store.rename_group(&groups[0].id, "C").unwrap();
    store.dissolve_group(&groups[0].id).unwrap();
    assert!(store.groups().unwrap().is_empty());
    let listed = store.list().unwrap();
    assert!(listed
        .iter()
        .all(|entry| entry.group.is_none() && entry.group_id.is_none()));
    let values = store.resolve(&all).unwrap();
    assert_eq!(values[0].value, "value-SE_PAIR-0");
    assert_eq!(values[1].value, "value-SE_PAIR-1");
    let error = store.dissolve_group(&groups[0].id).unwrap_err().to_string();
    assert!(error.contains(codes::SECRET_ENV_GROUP_NOT_FOUND), "{error}");
}

#[test]
fn moving_by_id_follows_renames_and_rejects_dissolved_groups() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "move-by-id");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    let pair = items("SE_BYID", 2);
    put(&store, &pair[..1], "A");
    put(&store, &pair[1..], "B");
    let all = names(&pair);
    let a = store.groups().unwrap().remove(0);

    // 组改了名，按 id 仍移进同一个组，不按旧名另建。
    store.rename_group(&a.id, "Renamed").unwrap();
    store.move_to_group_id(&all[1..], &a.id).unwrap();
    let groups = store.groups().unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].id, a.id);
    assert_eq!(groups[0].members, all);

    store.dissolve_group(&a.id).unwrap();
    let error = store
        .move_to_group_id(&all[..1], &a.id)
        .unwrap_err()
        .to_string();
    assert!(error.contains(codes::SECRET_ENV_GROUP_NOT_FOUND), "{error}");
    assert!(store.groups().unwrap().is_empty());
}

#[test]
fn moving_into_a_full_group_or_unknown_names_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "move-full");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    put(&store, &items("SE_FULL", SECRET_ENV_GROUP_MAX), "Full");
    put(&store, &items("SE_OTHER", 1), "Other");
    let error = store
        .move_to_group(&["SE_OTHER_0".to_owned()], Some("FULL"))
        .unwrap_err()
        .to_string();
    assert!(error.contains(codes::SECRET_ENV_GROUP_FULL), "{error}");
    assert_eq!(
        store
            .list()
            .unwrap()
            .iter()
            .find(|e| e.name == "SE_OTHER_0")
            .unwrap()
            .group
            .as_deref(),
        Some("Other")
    );
    assert!(store
        .move_to_group(&["SE_UNKNOWN".to_owned()], Some("Other"))
        .is_err());
    assert!(store
        .move_to_group(&["GH_TOKEN".to_owned()], Some("Other"))
        .is_err());
}

#[test]
fn deleting_variables_drops_their_membership() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "delete");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    let pair = items("SE_DEL", 2);
    put(&store, &pair, "Del");
    store.delete(&names(&pair)[..1]).unwrap();
    assert_eq!(store.groups().unwrap()[0].members, ["SE_DEL_1"]);
    store.delete(&names(&pair)[1..]).unwrap();
    assert!(store.groups().unwrap().is_empty());
}

#[test]
fn secret_group_expands_case_insensitively_without_duplicates() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "expand");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    put(&store, &items("SE_OSS", 2), "OSS");
    put(&store, &items("SE_SOLO", 1), "Solo");

    let expanded = store
        .expand_groups(
            &["SE_OSS_1".to_owned()],
            &["oss".to_owned(), " solo ".to_owned()],
        )
        .unwrap();
    assert_eq!(expanded, ["SE_OSS_1", "SE_OSS_0", "SE_SOLO_0"]);
    assert_eq!(store.expand_groups(&["X".to_owned()], &[]).unwrap(), ["X"]);

    let error = store
        .expand_groups(&[], &["missing".to_owned()])
        .unwrap_err()
        .to_string();
    assert!(error.contains(codes::SECRET_ENV_GROUP_NOT_FOUND), "{error}");

    let groups: Vec<String> = (0..3).map(|index| format!("G{index}")).collect();
    for (index, group) in groups.iter().enumerate() {
        put(
            &store,
            &items(&format!("SE_BIG{index}"), SECRET_ENV_GROUP_MAX),
            group,
        );
    }
    assert!(SECRET_ENV_GROUP_MAX * groups.len() > MAX_INJECT);
    let error = store.expand_groups(&[], &groups).unwrap_err().to_string();
    assert!(error.contains("SECRET_ENV_BATCH"), "{error}");
}
