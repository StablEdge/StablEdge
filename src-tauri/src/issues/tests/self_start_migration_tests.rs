//! Q322：`issue.self_started_at` 并进 v11（不升 v12）。v10 → v11 加上这一列、不回填；
//! 已是 v11 却缺这一列的库（Q322 之前升上来的）打开时由末档兜底补上，重复执行不报错。

use super::fixtures::{create, db};
use crate::issues::constants::ISSUES_SCHEMA_VERSION;
use crate::issues::self_start::{ISSUE_TABLE, SELF_STARTED_AT_COLUMN};
use crate::issues::store::migrate;
use crate::issues::sync_shared::route::SYNC_ROUTE_TABLE;
use rusqlite::Connection;

/// 这一列所在那一档的起始版本（v10 → v11）。
const BEFORE_V11: u32 = 10;

fn version(conn: &Connection) -> String {
    conn.query_row(
        "SELECT value FROM app_meta WHERE key = 'schema_version'",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

fn has_column(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [ISSUE_TABLE, SELF_STARTED_AT_COLUMN],
        |row| row.get(0),
    )
    .unwrap()
}

fn drop_column(conn: &Connection) {
    conn.execute_batch(&format!(
        "ALTER TABLE {ISSUE_TABLE} DROP COLUMN {SELF_STARTED_AT_COLUMN};"
    ))
    .unwrap();
    assert!(!has_column(conn));
}

fn self_started_of(conn: &Connection, id: &str) -> Option<i64> {
    conn.query_row(
        &format!("SELECT {SELF_STARTED_AT_COLUMN} FROM {ISSUE_TABLE} WHERE id = ?1"),
        [id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn fresh_db_has_nullable_self_started_at() {
    let mut conn = Connection::open_in_memory().unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(has_column(&conn));
}

/// v10 的库（没有路由表、没有这一列）跑 v10 → v11：列加上，已有任务不回填。
#[test]
fn v10_to_v11_adds_self_started_at_without_backfill() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    drop_column(&conn);
    conn.execute_batch(&format!(
        "DROP TABLE {SYNC_ROUTE_TABLE};
         UPDATE app_meta SET value = '{BEFORE_V11}' WHERE key = 'schema_version';"
    ))
    .unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(has_column(&conn));
    assert_eq!(self_started_of(&conn, &issue.id), None);
}

/// 已是 v11、缺这一列（dev / internal 测试库）：打开时补上，版本号不动；再跑一次幂等。
#[test]
fn v11_db_missing_self_started_at_gets_it_and_rerun_is_idempotent() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    drop_column(&conn);
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    migrate(&mut conn).unwrap();
    assert!(has_column(&conn));
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert_eq!(self_started_of(&conn, &issue.id), None);
    migrate(&mut conn).unwrap();
    assert!(has_column(&conn));
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
}
