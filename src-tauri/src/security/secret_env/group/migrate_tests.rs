//! 旧 `index.json` 分组串的懒转换（维护者验收的 5 条）：
//! 1. 全程不写 `index.json`（转换前后字节一致）；
//! 2. 转换先于该作用域的任何读写，并发首次访问只转换一次；
//! 3. 写下持久标记后，旧 `group` 字段不再参与分组；
//! 4. 索引坏了不报错、不丢变量：全部未分组，标记 `corrupt`；
//! 5. （迁移审计登记在 `migration_policy/user_db.rs`，这里不测。）

use super::super::SecretEnvStore;
use super::migrate::{self, marker_key, Outcome, MARKER_ABSENT, MARKER_CORRUPT, MARKER_DONE};
use super::tests::scope;
use super::SECRET_ENV_GROUP_MAX;
use crate::security::keyring::ApiKeyStore;
use crate::state::AccountScopeSnapshot;
use crate::storage::db::user_schema::runtime_get;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn index_path(root: &Path) -> PathBuf {
    root.join("secret_env").join("index.json")
}

/// 按 0.4.4 的落盘格式写一份旧索引，返回写入的字节。
fn write_legacy(root: &Path, entries: &[(&str, Value)]) -> Vec<u8> {
    let entries: Vec<Value> = entries
        .iter()
        .map(|(name, group)| {
            json!({
                "name": name,
                "description": "",
                "group": group,
                "createdAtMs": 1,
                "updatedAtMs": 1,
                "available": false,
            })
        })
        .collect();
    let body = serde_json::to_vec_pretty(&json!({ "version": 1, "entries": entries })).unwrap();
    write_raw(root, &body)
}

fn write_raw(root: &Path, body: &[u8]) -> Vec<u8> {
    std::fs::create_dir_all(root.join("secret_env")).unwrap();
    std::fs::write(index_path(root), body).unwrap();
    body.to_vec()
}

fn marker(scope: &AccountScopeSnapshot) -> Option<String> {
    let conn = crate::storage::db::open_user_db(&scope.user_root).unwrap();
    runtime_get(&conn, &marker_key(scope)).unwrap()
}

fn group_of(store: &SecretEnvStore<'_>, name: &str) -> Option<String> {
    store
        .groups()
        .unwrap()
        .into_iter()
        .find(|group| group.members.iter().any(|member| member == name))
        .map(|group| group.name)
}

#[test]
fn legacy_group_strings_become_groups_and_the_index_stays_byte_identical() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "legacy-buckets");
    let pair = json!("OSS_ACCESS_KEY_ID + OSS_ACCESS_KEY_SECRET");
    let before = write_legacy(
        dir.path(),
        &[
            ("OSS_ACCESS_KEY_ID", pair.clone()),
            (
                "OSS_ACCESS_KEY_SECRET",
                json!("  OSS_ACCESS_KEY_ID + OSS_ACCESS_KEY_SECRET "),
            ),
            ("DB_HOST", json!("DB_HOST + DB_USER")),
            ("DB_USER", json!("DB_HOST + DB_USER")),
            ("SOLO_KEY", Value::Null),
            ("BLANK_KEY", json!("   ")),
            ("lower_bad", pair.clone()),
            ("GH_TOKEN", pair),
        ],
    );
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();

    let groups = store.groups().unwrap();
    assert_eq!(groups.len(), 2, "{groups:?}");
    let oss = "OSS_ACCESS_KEY_ID + OSS_ACCESS_KEY_SECRET";
    assert_eq!(group_of(&store, "OSS_ACCESS_KEY_ID").as_deref(), Some(oss));
    assert_eq!(
        group_of(&store, "OSS_ACCESS_KEY_SECRET").as_deref(),
        Some(oss)
    );
    assert_eq!(
        group_of(&store, "DB_USER").as_deref(),
        Some("DB_HOST + DB_USER")
    );
    for ungrouped in ["SOLO_KEY", "BLANK_KEY", "lower_bad", "GH_TOKEN"] {
        assert_eq!(group_of(&store, ungrouped), None, "{ungrouped}");
    }
    let listed = store.list().unwrap();
    assert_eq!(listed.len(), 8, "一个变量都不丢");
    assert_eq!(marker(&scope).as_deref(), Some(MARKER_DONE));
    assert_eq!(std::fs::read(index_path(dir.path())).unwrap(), before);
}

#[test]
fn oversized_and_case_colliding_buckets_overflow_into_ungrouped() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "legacy-overflow");
    let mut entries: Vec<(String, Value)> = (0..SECRET_ENV_GROUP_MAX + 2)
        .map(|index| (format!("BIG_{index}"), json!("Big")))
        .collect();
    entries.push(("CASE_A".to_owned(), json!("Pair")));
    entries.push(("CASE_B".to_owned(), json!("pair")));
    entries.push(("CTRL_KEY".to_owned(), json!("Ctl\u{7}\n")));
    let entries: Vec<(&str, Value)> = entries
        .iter()
        .map(|(n, g)| (n.as_str(), g.clone()))
        .collect();
    let before = write_legacy(dir.path(), &entries);

    let outcome = migrate::run(&scope).unwrap();
    assert_eq!(
        outcome,
        Outcome::Converted {
            marker: MARKER_DONE,
            groups: 3,
            members: SECRET_ENV_GROUP_MAX + 3,
            ungrouped: 2,
        }
    );
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    let big = store
        .groups()
        .unwrap()
        .into_iter()
        .find(|g| g.name == "Big")
        .unwrap();
    let mut expected: Vec<String> = (0..SECRET_ENV_GROUP_MAX + 2)
        .map(|i| format!("BIG_{i}"))
        .collect();
    expected.sort();
    expected.truncate(SECRET_ENV_GROUP_MAX);
    assert_eq!(big.members, expected, "按变量名取前几个");
    assert_eq!(
        group_of(&store, "CASE_A"),
        group_of(&store, "CASE_B"),
        "折叠后同名合并"
    );
    assert_eq!(group_of(&store, "CTRL_KEY").as_deref(), Some("Ctl"));
    assert_eq!(std::fs::read(index_path(dir.path())).unwrap(), before);
}

#[test]
fn corrupt_index_marks_corrupt_without_error_or_rewrite() {
    for body in [&b"{ not json"[..], &br#"{"version":1,"entries":{}}"#[..]] {
        let dir = tempfile::tempdir().unwrap();
        let scope = scope(dir.path(), "legacy-corrupt");
        let before = write_raw(dir.path(), body);
        let keyring = ApiKeyStore::in_memory();
        let store = SecretEnvStore::new(&keyring, &scope).expect("坏索引不阻止构造");
        assert!(store.groups().unwrap().is_empty());
        assert_eq!(marker(&scope).as_deref(), Some(MARKER_CORRUPT));
        assert_eq!(std::fs::read(index_path(dir.path())).unwrap(), before);
    }
}

#[test]
fn missing_index_marks_absent_and_later_legacy_groups_are_ignored() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "legacy-absent");
    assert!(matches!(
        migrate::run(&scope).unwrap(),
        Outcome::Converted {
            marker: MARKER_ABSENT,
            groups: 0,
            ..
        }
    ));
    // 标记之后出现的旧组串（如降级到 0.4.4 再升回来）不再参与分组。
    write_legacy(
        dir.path(),
        &[("LATE_A", json!("Late")), ("LATE_B", json!("Late"))],
    );
    assert_eq!(migrate::run(&scope).unwrap(), Outcome::AlreadyDone);
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    assert!(store.groups().unwrap().is_empty());
    assert!(store
        .list()
        .unwrap()
        .iter()
        .all(|entry| entry.group.is_none()));
}

#[test]
fn concurrent_first_access_converts_exactly_once() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "legacy-concurrent");
    let before = write_legacy(
        dir.path(),
        &[("RACE_A", json!("Race")), ("RACE_B", json!("Race"))],
    );
    let outcomes: Vec<Outcome> = std::thread::scope(|threads| {
        let handles: Vec<_> = (0..6)
            .map(|_| threads.spawn(|| migrate::run(&scope).unwrap()))
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect()
    });
    let converted = outcomes
        .iter()
        .filter(|outcome| matches!(outcome, Outcome::Converted { .. }))
        .count();
    assert_eq!(converted, 1, "{outcomes:?}");
    let keyring = ApiKeyStore::in_memory();
    let store = SecretEnvStore::new(&keyring, &scope).unwrap();
    let groups = store.groups().unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].members, ["RACE_A", "RACE_B"]);
    assert_eq!(std::fs::read(index_path(dir.path())).unwrap(), before);
}

#[test]
fn conversion_runs_before_the_first_read_of_the_scope() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "legacy-first-read");
    write_legacy(
        dir.path(),
        &[("FIRST_A", json!("First")), ("FIRST_B", json!("First"))],
    );
    let keyring = ApiKeyStore::in_memory();
    // 第一个动作就是展开 `secret_group`：构造时已完成转换，展开能找到旧组。
    let expanded = SecretEnvStore::new(&keyring, &scope)
        .unwrap()
        .expand_groups(&[], &["first".to_owned()])
        .unwrap();
    assert_eq!(expanded, ["FIRST_A", "FIRST_B"]);
}

#[test]
fn non_string_legacy_groups_are_ungrouped() {
    let dir = tempfile::tempdir().unwrap();
    let scope = scope(dir.path(), "legacy-shapes");
    write_legacy(
        dir.path(),
        &[
            ("NUM_KEY", json!(7)),
            ("OBJ_KEY", json!({"a": 1})),
            ("OK_A", json!("Ok")),
        ],
    );
    let outcome = migrate::run(&scope).unwrap();
    assert!(matches!(
        outcome,
        Outcome::Converted {
            marker: MARKER_DONE,
            groups: 1,
            members: 1,
            ungrouped: 2
        }
    ));
}
