//! Q272③a：映射表加 `started_at`（v9）的迁移：新库、从 v8 带存量行升级（不回填）、重跑幂等。

use super::fixtures::{create, db};
use crate::issues::colleague::schema::{
    migrate_colleague_started_at, COLLEAGUE_TASK_TABLE, STARTED_AT_COLUMN,
};
use crate::issues::constants::ISSUES_SCHEMA_VERSION;
use crate::issues::store::migrate;
use rusqlite::Connection;

/// 这一档的起始版本（v8 → v9）。
const BEFORE_STARTED_STEP: u32 = 8;

fn version(conn: &Connection) -> String {
    conn.query_row(
        "SELECT value FROM app_meta WHERE key = 'schema_version'",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

fn has_started_column(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [COLLEAGUE_TASK_TABLE, STARTED_AT_COLUMN],
        |row| row.get(0),
    )
    .unwrap()
}

fn insert_mapping(conn: &Connection, issue_id: &str) {
    conn.execute(
        "INSERT INTO issue_colleague_task (issue_id, share_uuid, request_id, role,
             assignee_user_uuid, status, status_at, created_at, updated_at)
         VALUES (?1, 'share-1', 'req-1', 'assignee', 'user-b', 'accepted', 1, 1, 1)",
        [issue_id],
    )
    .unwrap();
}

#[test]
fn fresh_db_has_nullable_started_at() {
    let mut conn = Connection::open_in_memory().unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(has_started_column(&conn));
}

#[test]
fn upgrade_from_v8_keeps_rows_and_does_not_backfill() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    conn.execute_batch(&format!(
        "ALTER TABLE {COLLEAGUE_TASK_TABLE} DROP COLUMN {STARTED_AT_COLUMN};
         UPDATE app_meta SET value = '{BEFORE_STARTED_STEP}' WHERE key = 'schema_version';"
    ))
    .unwrap();
    insert_mapping(&conn, &issue.id);
    assert!(!has_started_column(&conn));
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(has_started_column(&conn));
    let started: Option<i64> = conn
        .query_row(
            "SELECT started_at FROM issue_colleague_task WHERE issue_id = ?1",
            [&issue.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(started, None);
}

#[test]
fn started_step_is_rerunnable() {
    let (_dir, mut conn) = db();
    let tx = conn.transaction().unwrap();
    migrate_colleague_started_at(&tx).unwrap();
    migrate_colleague_started_at(&tx).unwrap();
    tx.commit().unwrap();
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [BEFORE_STARTED_STEP.to_string()],
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(has_started_column(&conn));
}
