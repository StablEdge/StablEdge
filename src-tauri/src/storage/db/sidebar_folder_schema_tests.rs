//! 侧栏分组两张表的开库建表：旧库开库时补上、重复开库幂等且不丢行、表被改坏或建不上时开库报错、
//! 新表在库里时整库主契约照常通过。

use super::*;
use crate::storage::db::constants::USER_DB_FILE;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;
use crate::storage::db::user_schema_contract::verify_user_db_schema;
use rusqlite::OpenFlags;
use tempfile::tempdir;

const DROP_TABLES: &str = "DROP TABLE thread_folder; DROP TABLE sidebar_folder;";
const TAMPER_FOLDER_TABLE: &str =
    "DROP TABLE sidebar_folder; CREATE TABLE sidebar_folder (id TEXT PRIMARY KEY);";
const INSERT_FOLDER: &str = "INSERT INTO sidebar_folder \
     (id, workspace_uuid, name, icon, color, pinned, position, created_at, updated_at) \
     VALUES ('folder-a', 'ws-a', 'A', 'folder', 'neutral', 0, 0, 1, 1)";

fn has_table(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [table],
        |row| row.get(0),
    )
    .unwrap()
}

fn folder_rows(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM sidebar_folder", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn old_db_without_the_tables_gets_them_on_open() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute_batch(DROP_TABLES).unwrap();
    assert!(!has_table(&conn, TABLE_SIDEBAR_FOLDER));
    drop(conn);

    // 删表改了 schema cookie：重新开库会再校验一次并建表。
    let conn = open_user_db(dir.path()).unwrap();
    assert!(has_table(&conn, TABLE_SIDEBAR_FOLDER));
    assert!(has_table(&conn, TABLE_THREAD_FOLDER));
    verify_schema(&conn).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
}

#[test]
fn repeated_open_and_ensure_are_idempotent_and_keep_rows() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(INSERT_FOLDER, []).unwrap();
    drop(conn);
    for _ in 0..3 {
        let conn = open_user_db(dir.path()).unwrap();
        ensure_tables(&conn).unwrap();
        ensure_tables(&conn).unwrap();
        verify_schema(&conn).unwrap();
        assert_eq!(folder_rows(&conn), 1);
    }
}

#[test]
fn tampered_table_fails_the_open() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute_batch(TAMPER_FOLDER_TABLE).unwrap();
    drop(conn);
    assert!(open_user_db(dir.path()).is_err());
}

#[test]
fn tables_that_cannot_be_created_are_an_error() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join(USER_DB_FILE);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch("CREATE TABLE thread (id TEXT PRIMARY KEY);")
        .unwrap();
    drop(conn);

    let read_only = OpenFlags::SQLITE_OPEN_READ_ONLY;
    let conn = Connection::open_with_flags(&db_path, read_only).unwrap();
    assert!(ensure_tables(&conn).is_err());
}

#[test]
fn main_contract_still_passes_with_the_new_tables() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert!(has_table(&conn, TABLE_SIDEBAR_FOLDER));
    verify_user_db_schema(&conn).unwrap();
    verify_schema(&conn).unwrap();
}
