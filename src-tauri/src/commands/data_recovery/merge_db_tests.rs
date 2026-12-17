//! `merge_db` 的回归测试：行级合并只补缺不覆盖、产出文件冲突 fail-closed、配置只合并安全字段、
//! 独立数据库与凭据库的读取边界。

use super::*;
use tempfile::tempdir;

fn insert_workspace(conn: &Connection, id: &str, name: &str) {
    conn.execute(
        "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at)
         VALUES (?1, ?2, ?3, '1', '1')",
        rusqlite::params![id, format!("C:/{id}"), name],
    )
    .unwrap();
}

#[test]
fn workspace_rows_import_skip_and_conflict_without_overwrite() {
    let source = tempdir().unwrap();
    let target = tempdir().unwrap();
    let source_db = open_user_db(source.path()).unwrap();
    let target_db = open_user_db(target.path()).unwrap();
    insert_workspace(&source_db, "new", "source new");
    insert_workspace(&source_db, "same", "same");
    insert_workspace(&source_db, "conflict", "source");
    insert_workspace(&target_db, "same", "same");
    insert_workspace(&target_db, "conflict", "target");
    drop(source_db);
    drop(target_db);

    let result =
        merge_database_domain(source.path(), target.path(), RecoveryDomain::Workspace).unwrap();
    assert_eq!(result.counter.imported, 1);
    assert_eq!(result.counter.skipped, 1);
    assert_eq!(result.counter.conflicted, 1);

    let target_db = open_user_db(target.path()).unwrap();
    let name: String = target_db
        .query_row(
            "SELECT name FROM workspace WHERE uuid='conflict'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(name, "target");
}

#[test]
fn workspace_domain_restores_composite_members_after_workspaces() {
    let source = tempdir().unwrap();
    let target = tempdir().unwrap();
    let source_db = open_user_db(source.path()).unwrap();
    open_user_db(target.path()).unwrap();
    insert_workspace(&source_db, "composite", "Composite");
    insert_workspace(&source_db, "member", "Member");
    source_db
        .execute(
            "UPDATE workspace SET kind='composite' WHERE uuid='composite'",
            [],
        )
        .unwrap();
    source_db
        .execute(
            "INSERT INTO workspace_member (
                composite_uuid, member_uuid, member_path, member_name, position
             ) VALUES ('composite', 'member', 'C:/member', 'Member', 0)",
            [],
        )
        .unwrap();
    drop(source_db);

    let result =
        merge_database_domain(source.path(), target.path(), RecoveryDomain::Workspace).unwrap();
    assert_eq!(result.counter.imported, 3);
    let target_db = open_user_db(target.path()).unwrap();
    let count: i64 = target_db
        .query_row("SELECT COUNT(*) FROM workspace_member", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn output_with_missing_file_fails_closed() {
    let source = tempdir().unwrap();
    let target = tempdir().unwrap();
    let source_db = open_user_db(source.path()).unwrap();
    open_user_db(target.path()).unwrap();
    source_db
        .execute(
            "INSERT INTO output (
                id, idempotency_key, thread_id, file_name, stored_path, file_size,
                source, created_at
             ) VALUES ('o1', 'k1', 't1', 'lost.txt', 'lost.txt', 1, 'import', 1)",
            [],
        )
        .unwrap();
    drop(source_db);

    let result =
        merge_database_domain(source.path(), target.path(), RecoveryDomain::Output).unwrap();
    assert_eq!(result.counter.imported, 0);
    assert_eq!(result.counter.failed, 1);
}

#[test]
fn output_file_conflict_does_not_insert_metadata_or_overwrite_file() {
    let source = tempdir().unwrap();
    let target = tempdir().unwrap();
    let source_file = source.path().join("outputs").join("result.txt");
    let target_file = target.path().join("outputs").join("result.txt");
    std::fs::create_dir_all(source_file.parent().unwrap()).unwrap();
    std::fs::create_dir_all(target_file.parent().unwrap()).unwrap();
    std::fs::write(&source_file, b"source").unwrap();
    std::fs::write(&target_file, b"target").unwrap();
    let source_db = open_user_db(source.path()).unwrap();
    open_user_db(target.path()).unwrap();
    source_db
        .execute(
            "INSERT INTO output (
                id, idempotency_key, thread_id, file_name, stored_path, file_size,
                source, created_at
             ) VALUES ('o1', 'k1', 't1', 'result.txt', 'outputs/result.txt', 6, 'import', 1)",
            [],
        )
        .unwrap();
    drop(source_db);

    let result =
        merge_database_domain(source.path(), target.path(), RecoveryDomain::Output).unwrap();
    assert_eq!(result.counter.conflicted, 1);
    assert_eq!(std::fs::read(&target_file).unwrap(), b"target");
    let target_db = open_user_db(target.path()).unwrap();
    let count: i64 = target_db
        .query_row("SELECT COUNT(*) FROM output WHERE id='o1'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn output_files_inside_source_scope_are_part_of_snapshot_inputs() {
    let source = tempdir().unwrap();
    let file = source.path().join("outputs").join("result.txt");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, b"result").unwrap();
    let db = open_user_db(source.path()).unwrap();
    db.execute(
        "INSERT INTO output (
            id, idempotency_key, thread_id, file_name, stored_path, file_size,
            source, created_at
         ) VALUES ('o1', 'k1', 't1', 'result.txt', 'outputs/result.txt', 6, 'import', 1)",
        [],
    )
    .unwrap();
    drop(db);

    assert_eq!(
        discover_output_inputs(source.path()).unwrap(),
        vec![std::path::PathBuf::from("outputs/result.txt")]
    );
}

#[test]
fn configuration_imports_only_safe_fields() {
    let source = tempdir().unwrap();
    let target = tempdir().unwrap();
    let source_db = open_user_db(source.path()).unwrap();
    let target_db = open_user_db(target.path()).unwrap();
    let mut source_config = crate::security::UserConfig::default_config(source.path());
    source_config.output_retention_days = 99;
    source_config.access_scope = crate::security::user_config::AccessScope::Full;
    // 源库是旧版写的，带着 0.4.6 已删的持久白名单。
    let mut source_json = serde_json::to_value(&source_config).unwrap();
    source_json["product_allowlist"] = serde_json::json!(["C:/unsafe"]);
    let target_config = crate::security::UserConfig::default_config(target.path());
    source_db
        .execute(
            "INSERT INTO user_config (id, config_json, updated_at) VALUES (1, ?1, '1')",
            [source_json.to_string()],
        )
        .unwrap();
    target_db
        .execute(
            "INSERT INTO user_config (id, config_json, updated_at) VALUES (1, ?1, '1')",
            [serde_json::to_string(&target_config).unwrap()],
        )
        .unwrap();
    drop(source_db);
    drop(target_db);

    let result =
        merge_database_domain(source.path(), target.path(), RecoveryDomain::Configuration).unwrap();
    assert_eq!(result.counter.updated, 1);
    let restored = crate::security::UserConfig::load(target.path());
    assert_eq!(restored.output_retention_days, 99);
    assert!(matches!(
        restored.access_scope,
        crate::security::user_config::AccessScope::Restricted
    ));
    assert!(restored.legacy_product_allowlist.is_empty());
    let target_json: String = open_user_db(target.path())
        .unwrap()
        .query_row(
            "SELECT config_json FROM user_config WHERE id=1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!target_json.contains("product_allowlist"), "{target_json}");
}

fn independent_preferences(path: &Path, version: u32) -> Connection {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         CREATE TABLE preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO app_meta (key, value) VALUES ('schema_version', ?1)",
        [version.to_string()],
    )
    .unwrap();
    conn
}

#[test]
fn independent_database_recovery_keeps_target_on_conflict() {
    let root = tempdir().unwrap();
    let source_path = root.path().join("source.db");
    let target_path = root.path().join("target.db");
    let source = independent_preferences(&source_path, 1);
    let mut target = independent_preferences(&target_path, 1);
    source
        .execute_batch(
            "INSERT INTO preferences VALUES ('new', 'source');
             INSERT INTO preferences VALUES ('same', 'same');
             INSERT INTO preferences VALUES ('conflict', 'source');",
        )
        .unwrap();
    target
        .execute_batch(
            "INSERT INTO preferences VALUES ('same', 'same');
             INSERT INTO preferences VALUES ('conflict', 'target');",
        )
        .unwrap();

    let result =
        merge_independent_database(&source_path, &mut target, 1, &["preferences"]).unwrap();
    assert_eq!(result.counter.imported, 1);
    assert_eq!(result.counter.skipped, 1);
    assert_eq!(result.counter.conflicted, 1);
    let conflict: String = target
        .query_row(
            "SELECT value FROM preferences WHERE key='conflict'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(conflict, "target");
}

#[test]
fn independent_database_recovery_rejects_newer_source_before_writes() {
    let root = tempdir().unwrap();
    let source_path = root.path().join("source.db");
    let target_path = root.path().join("target.db");
    let source = independent_preferences(&source_path, 2);
    source
        .execute("INSERT INTO preferences VALUES ('new', 'source')", [])
        .unwrap();
    let mut target = independent_preferences(&target_path, 1);

    let error =
        merge_independent_database(&source_path, &mut target, 1, &["preferences"]).unwrap_err();
    assert_eq!(error.code, codes::SOURCE_DB_UNREADABLE);
    let count: i64 = target
        .query_row("SELECT COUNT(*) FROM preferences", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn credential_recovery_reports_encryption_key_ids() {
    let root = tempdir().unwrap();
    let source_path = root.path().join("browser_credentials.db");
    let conn = Connection::open(&source_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE browser_credentials (
             id TEXT PRIMARY KEY,
             key_id TEXT NOT NULL
         );
         INSERT INTO browser_credentials VALUES ('a', 'account-key');
         INSERT INTO browser_credentials VALUES ('b', 'legacy_global');",
    )
    .unwrap();
    drop(conn);

    let mut ids = credential_key_ids(&source_path).unwrap();
    ids.sort();
    assert_eq!(ids, vec!["account-key", "legacy_global"]);
}
