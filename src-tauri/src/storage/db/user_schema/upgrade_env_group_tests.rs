//! 升级样本（Q-84）：0.4.4 的 `secret_env/index.json` 带成对录入时写下的分组串
//! （`A + B`），升到当前 user.db 版本后第一次读取，分组按原批次归入 v66 组表，
//! 且 `index.json` 字节不变（开库迁移与懒转换都不写它）。
//!
//! 样本在 `scripts/fixtures/upgrade/env-groups/`：放子目录是因为通用矩阵
//! （[`super::upgrade_tests`]）与 `check:upgrade-fixtures` 只扫顶层 `*.json`、字段集固定。
//! 测试名含 `upgrade_fixture_matrix`，随 `npm run test:e2e:upgrade` 一起跑。

use super::super::constants::USER_DB_FILE;
use super::super::migration::read_schema_version;
use super::super::secret_env_group_schema::SCHEMA_VERSION_SECRET_ENV_GROUP;
use super::*;
use crate::security::keyring::ApiKeyStore;
use crate::security::principal::PRINCIPAL_HASH_VERSION_V2;
use crate::security::secret_env::SecretEnvStore;
use crate::state::AccountScopeSnapshot;
use serde_json::{json, Value};

#[derive(serde::Deserialize)]
struct ExpectedGroup {
    name: String,
    members: Vec<String>,
}

#[derive(serde::Deserialize)]
struct EnvGroupFixture {
    fixture_version: u32,
    source_app_version: String,
    user_schema_version: u32,
    auth_tenant_id: String,
    principal_key: String,
    /// 0.4.4 索引条目的 `name` / `description` / `group`（可缺、可为 null），可带未知字段。
    index_entries: Vec<Value>,
    /// 按组名排序；成员按变量名排序（转换时同批按名字入组）。
    expected_groups: Vec<ExpectedGroup>,
    expected_ungrouped: Vec<String>,
}

fn load_fixtures() -> Vec<(String, EnvGroupFixture)> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/fixtures/upgrade/env-groups");
    let mut fixtures: Vec<(String, EnvGroupFixture)> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
        .map(|entry| {
            let raw = std::fs::read_to_string(entry.path()).unwrap();
            let label = entry.file_name().to_string_lossy().into_owned();
            (label, serde_json::from_str(&raw).unwrap())
        })
        .collect();
    fixtures.sort_by(|a, b| a.0.cmp(&b.0));
    fixtures
}

fn scope(fixture: &EnvGroupFixture, root: &Path) -> AccountScopeSnapshot {
    AccountScopeSnapshot {
        auth_tenant_id: fixture.auth_tenant_id.clone(),
        tenant_id: fixture.auth_tenant_id.clone(),
        principal_key: fixture.principal_key.clone(),
        storage_tenant_key: "fixture-storage-tenant".to_owned(),
        storage_user_key: "fixture-storage-user".to_owned(),
        hash_version: PRINCIPAL_HASH_VERSION_V2,
        user_id: "compat".to_owned(),
        user_hash: "fixture-storage-user".to_owned(),
        user_root: root.to_path_buf(),
    }
}

/// 按 0.4.4 `index::write` 的格式（`to_vec_pretty`、camelCase、`available` 恒 false）落盘。
fn write_legacy_index(root: &Path, fixture: &EnvGroupFixture) -> Vec<u8> {
    let entries: Vec<Value> = fixture
        .index_entries
        .iter()
        .map(|entry| {
            let mut entry = entry.clone();
            let object = entry.as_object_mut().expect("index entry is an object");
            object
                .entry("createdAtMs")
                .or_insert(json!(1_700_000_000_000_i64));
            object
                .entry("updatedAtMs")
                .or_insert(json!(1_700_000_000_000_i64));
            object.entry("available").or_insert(json!(false));
            entry
        })
        .collect();
    let body = serde_json::to_vec_pretty(&json!({ "version": 1, "entries": entries })).unwrap();
    std::fs::create_dir_all(root.join("secret_env")).unwrap();
    std::fs::write(root.join("secret_env").join("index.json"), &body).unwrap();
    body
}

fn read_index(root: &Path) -> Vec<u8> {
    std::fs::read(root.join("secret_env").join("index.json")).unwrap()
}

#[test]
fn upgrade_fixture_matrix_env_groups_land_in_group_tables_and_index_is_untouched() {
    let fixtures = load_fixtures();
    assert!(!fixtures.is_empty(), "env-groups 样本目录不能为空");
    for (label, fixture) in fixtures {
        assert_eq!(fixture.fixture_version, 1, "{label}");
        assert!(!fixture.source_app_version.is_empty(), "{label}");
        assert!(
            fixture.user_schema_version < SCHEMA_VERSION_SECRET_ENV_GROUP,
            "{label}: 样本必须早于 v66"
        );
        let root = tempfile::tempdir().unwrap();

        // 历史库：迁移链前缀停在样本版本，还没有组表。
        {
            let conn = Connection::open(root.path().join(USER_DB_FILE)).unwrap();
            migrate_user_db(&conn, 0, fixture.user_schema_version).unwrap();
            assert_eq!(
                read_schema_version(&conn).unwrap(),
                fixture.user_schema_version
            );
            let has_group_table: bool = conn
                .query_row(
                    "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name='secret_env_group'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(!has_group_table, "{label}");
        }
        let before = write_legacy_index(root.path(), &fixture);

        // 开库迁移：只建表，不碰 index.json。
        let conn = open_user_db(root.path()).unwrap();
        assert_eq!(
            read_schema_version(&conn).unwrap(),
            USER_SCHEMA_VERSION,
            "{label}"
        );
        drop(conn);
        assert_eq!(
            read_index(root.path()),
            before,
            "{label}: 开库迁移不得改 index.json"
        );

        // 第一次读取触发懒转换。
        let scope = scope(&fixture, root.path());
        let keyring = ApiKeyStore::in_memory();
        let store = SecretEnvStore::new(&keyring, &scope).unwrap();
        let groups = store.groups().unwrap();
        let actual: Vec<(String, Vec<String>)> = groups
            .iter()
            .map(|group| (group.name.clone(), group.members.clone()))
            .collect();
        let expected: Vec<(String, Vec<String>)> = fixture
            .expected_groups
            .iter()
            .map(|group| (group.name.clone(), group.members.clone()))
            .collect();
        assert_eq!(actual, expected, "{label}");

        let listed = store.list().unwrap();
        assert_eq!(
            listed.len(),
            fixture.index_entries.len(),
            "{label}: 一个变量都不丢"
        );
        for entry in &listed {
            let expected_group = fixture
                .expected_groups
                .iter()
                .find(|group| group.members.contains(&entry.name))
                .map(|group| group.name.as_str());
            assert_eq!(
                entry.group.as_deref(),
                expected_group,
                "{label}: {}",
                entry.name
            );
            if fixture.expected_ungrouped.contains(&entry.name) {
                assert!(
                    entry.group.is_none() && entry.group_id.is_none(),
                    "{label}: {}",
                    entry.name
                );
            }
        }
        assert_eq!(
            read_index(root.path()),
            before,
            "{label}: 懒转换不得改 index.json"
        );

        // 再次构造不重复转换，分组不变。
        let again = SecretEnvStore::new(&keyring, &scope)
            .unwrap()
            .groups()
            .unwrap();
        assert_eq!(again, groups, "{label}");
    }
}
