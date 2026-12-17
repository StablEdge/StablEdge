//! 归档两列的开库补列：旧库补得上、补到一半被打断能续上且不丢行、重复开库幂等、旧版写法照常、
//! 没有表时跳过、表在而补列失败时报错不吞。`upsert_thread` 不碰 `thread.archived_at` 的用例在
//! `commands/storage/thread_db/archive_tests.rs`（`upsert_thread` 只对 `commands::storage` 可见）。

use super::*;
use crate::storage::db::constants::USER_DB_FILE;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;
use rusqlite::OpenFlags;
use tempfile::tempdir;

const DROP_WORKSPACE_ARCHIVED_AT: &str = "ALTER TABLE workspace DROP COLUMN archived_at";
const DROP_THREAD_ARCHIVED_AT: &str = "ALTER TABLE thread DROP COLUMN archived_at";
/// 旧版程序的写法：不带 `archived_at`。
const LEGACY_WORKSPACE_INSERT: &str =
    "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
     VALUES (?1, 'C:/p', 'p', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')";
const LEGACY_THREAD_INSERT: &str =
    "INSERT INTO thread (id, title, meta_json, updated_at, created_at) VALUES (?1, 't', '{}', 1, 1)";
const WS: &str = "ws-legacy";
const THREAD: &str = "thread-legacy";

fn archived_at_count(conn: &Connection, table: &str) -> usize {
    conn.prepare("SELECT name FROM pragma_table_info(?1)")
        .unwrap()
        .query_map([table], |row| row.get::<_, String>(0))
        .unwrap()
        .map(Result::unwrap)
        .filter(|name| name == COLUMN_ARCHIVED_AT)
        .count()
}

fn assert_both_columns_once(conn: &Connection) {
    assert_eq!(archived_at_count(conn, TABLE_WORKSPACE), 1);
    assert_eq!(archived_at_count(conn, TABLE_THREAD), 1);
}

fn row_count(conn: &Connection, table: &str, id_column: &str, id: &str) -> i64 {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM {table} WHERE {id_column} = ?1"),
        [id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn legacy_db_without_both_columns_gets_them_on_open() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert_both_columns_once(&conn);
    conn.execute_batch(DROP_WORKSPACE_ARCHIVED_AT).unwrap();
    conn.execute_batch(DROP_THREAD_ARCHIVED_AT).unwrap();
    assert_eq!(archived_at_count(&conn, TABLE_WORKSPACE), 0);
    assert_eq!(archived_at_count(&conn, TABLE_THREAD), 0);
    drop(conn);

    // 删列改了 schema cookie：重新开库会再校验一次并补上列。
    let conn = open_user_db(dir.path()).unwrap();
    assert_both_columns_once(&conn);
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
}

#[test]
fn interrupted_after_one_column_completes_the_other_and_keeps_rows() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(LEGACY_WORKSPACE_INSERT, [WS]).unwrap();
    conn.execute(LEGACY_THREAD_INSERT, [THREAD]).unwrap();
    // 模拟只加了 workspace 一列就被打断。
    conn.execute_batch(DROP_THREAD_ARCHIVED_AT).unwrap();
    drop(conn);

    let conn = open_user_db(dir.path()).unwrap();
    assert_both_columns_once(&conn);
    assert_eq!(row_count(&conn, TABLE_WORKSPACE, "uuid", WS), 1);
    assert_eq!(row_count(&conn, TABLE_THREAD, "id", THREAD), 1);
}

#[test]
fn repeated_open_and_ensure_are_idempotent() {
    let dir = tempdir().unwrap();
    for _ in 0..3 {
        let conn = open_user_db(dir.path()).unwrap();
        ensure_archive_columns(&conn).unwrap();
        ensure_archive_columns(&conn).unwrap();
        assert_both_columns_once(&conn);
        assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    }
}

#[test]
fn old_version_inserts_still_work_and_read_as_null() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(LEGACY_WORKSPACE_INSERT, [WS]).unwrap();
    conn.execute(LEGACY_THREAD_INSERT, [THREAD]).unwrap();

    let workspace: Option<String> = conn
        .query_row(
            "SELECT archived_at FROM workspace WHERE uuid = ?1",
            [WS],
            |row| row.get(0),
        )
        .unwrap();
    let thread: Option<i64> = conn
        .query_row(
            "SELECT archived_at FROM thread WHERE id = ?1",
            [THREAD],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(workspace, None);
    assert_eq!(thread, None);
}

#[test]
fn missing_tables_are_skipped_without_creating_them() {
    let conn = Connection::open_in_memory().unwrap();
    ensure_archive_columns(&conn).unwrap();
    assert!(!has_table(&conn, TABLE_WORKSPACE).unwrap());
    assert!(!has_table(&conn, TABLE_THREAD).unwrap());
}

#[test]
fn existing_table_that_cannot_take_the_column_is_an_error() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join(USER_DB_FILE);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch("CREATE TABLE thread (id TEXT PRIMARY KEY);")
        .unwrap();
    drop(conn);

    let read_only = OpenFlags::SQLITE_OPEN_READ_ONLY;
    let conn = Connection::open_with_flags(&db_path, read_only).unwrap();
    assert!(ensure_archive_columns(&conn).is_err());
}
