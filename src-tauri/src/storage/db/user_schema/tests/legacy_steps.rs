//! 历史版本迁移步骤（v15–v26）与用量分段。

use super::*;

#[test]
fn v15_migrates_unused_output_rows() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join(crate::storage::db::constants::USER_DB_FILE);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta (key, value) VALUES ('schema_version', '14');
         CREATE TABLE output (
            id TEXT PRIMARY KEY,
            workspace_uuid TEXT,
            thread_id TEXT NOT NULL,
            rel_path TEXT NOT NULL,
            kind TEXT NOT NULL,
            created_at TEXT NOT NULL
         );
         INSERT INTO output (
            id, workspace_uuid, thread_id, rel_path, kind, created_at
         ) VALUES (
            'legacy-id', NULL, 'thread-old', 'out/report.txt', 'file', '42'
         );",
    )
    .unwrap();
    drop(conn);

    let conn = open_user_db(dir.path()).unwrap();
    let migrated: (String, String, String, i64) = conn
        .query_row(
            "SELECT idempotency_key, thread_id, stored_path, created_at
             FROM output WHERE id = 'legacy-id'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(migrated.0, "legacy-db:legacy-id");
    assert_eq!(migrated.1, "thread-old");
    assert_eq!(migrated.2, "out/report.txt");
    assert_eq!(migrated.3, 42);
}

#[test]
fn v18_drops_cli_registry_from_v17_database() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join(crate::storage::db::constants::USER_DB_FILE);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta (key, value) VALUES ('schema_version', '17');
         CREATE TABLE cli_registry (name TEXT PRIMARY KEY);
         INSERT INTO cli_registry (name) VALUES ('legacy-cli');",
    )
    .unwrap();
    drop(conn);

    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    assert!(!table_exists(&conn, "cli_registry"));
}

#[test]
fn v26_migrates_legacy_thread_usage_segment_without_backfill() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join(crate::storage::db::constants::USER_DB_FILE);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta (key, value) VALUES ('schema_version', '25');
         CREATE TABLE thread (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            meta_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT NOT NULL
         );
         INSERT INTO thread (id, title, updated_at) VALUES ('legacy', 'old', '1');",
    )
    .unwrap();
    drop(conn);

    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    let legacy: (Option<String>, Option<String>) = conn
        .query_row(
            "SELECT usage_segment_id, mode_signature FROM thread WHERE id = 'legacy'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(legacy, (None, None));
}

#[test]
fn v26_migration_recovers_after_partial_column_addition() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join(crate::storage::db::constants::USER_DB_FILE);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta (key, value) VALUES ('schema_version', '25');
         CREATE TABLE thread (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            meta_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT NOT NULL,
            usage_segment_id TEXT
         );
         INSERT INTO thread (id, title, updated_at, usage_segment_id)
         VALUES ('legacy', 'old', '1', 'existing-segment');",
    )
    .unwrap();
    drop(conn);

    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    let migrated: (Option<String>, Option<String>) = conn
        .query_row(
            "SELECT usage_segment_id, mode_signature FROM thread WHERE id = 'legacy'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(migrated, (Some("existing-segment".to_string()), None));
}

#[test]
fn thread_usage_segment_reuses_same_mode_and_rotates_on_mode_change() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at) VALUES ('t', 'x', '{}', '1')",
        [],
    )
    .unwrap();

    let first =
        resolve_thread_usage_segment(&conn, "t", None, "agent:lite", "generated-1").unwrap();
    assert_eq!(first, "generated-1");
    drop(conn);

    let conn = open_user_db(dir.path()).unwrap();
    let reused =
        resolve_thread_usage_segment(&conn, "t", None, "agent:lite", "generated-2").unwrap();
    assert_eq!(reused, "generated-1");
    let rotated =
        resolve_thread_usage_segment(&conn, "t", None, "agent:complex", "generated-3").unwrap();
    assert_eq!(rotated, "generated-3");
    let explicit =
        resolve_thread_usage_segment(&conn, "t", Some("frontend-segment"), "chat", "unused")
            .unwrap();
    assert_eq!(explicit, "frontend-segment");
}

#[test]
fn v19_repairs_output_table_missing_workspace_uuid() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join(crate::storage::db::constants::USER_DB_FILE);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta (key, value) VALUES ('schema_version', '18');
         CREATE TABLE output (
            id TEXT PRIMARY KEY,
            idempotency_key TEXT NOT NULL UNIQUE,
            thread_id TEXT NOT NULL,
            turn_id TEXT NOT NULL DEFAULT '',
            stream_id TEXT,
            tool_call_id TEXT,
            file_name TEXT NOT NULL,
            stored_path TEXT NOT NULL,
            file_size INTEGER NOT NULL,
            mime_type TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            description TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL,
            \"primary\" INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL
         );
         CREATE INDEX idx_output_created_cursor
            ON output(created_at DESC, id DESC);
         CREATE INDEX idx_output_thread_created
            ON output(thread_id, created_at ASC, id ASC);",
    )
    .unwrap();
    drop(conn);

    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    let has_workspace_uuid: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM pragma_table_info('output')
             WHERE name = 'workspace_uuid'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(has_workspace_uuid);
    let has_workspace_index: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master
             WHERE type = 'index' AND name = 'idx_output_workspace_created'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(has_workspace_index);
}
