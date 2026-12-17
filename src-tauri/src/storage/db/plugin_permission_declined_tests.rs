//! `plugin_permission.declined` 的开库补列：幂等、旧表补得上、旧版写法照常、不升 schema 版本、
//! 没有表时跳过且不建表（部分表旧库照常开库）、表在而补列失败时报错不吞。

use super::*;
use crate::storage::db::constants::USER_DB_FILE;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;
use rusqlite::OpenFlags;
use tempfile::tempdir;

/// v13 建的旧表（没有 `declined`）；外键在内存库里不生效，省掉 `plugin_registry`。
const LEGACY_TABLE: &str = "CREATE TABLE plugin_permission (
    plugin_id TEXT NOT NULL, permission TEXT NOT NULL, scope_id TEXT NOT NULL DEFAULT '',
    granted INTEGER NOT NULL, granted_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, permission, scope_id)
)";
/// 旧版程序的写法：不带 `declined`。
const LEGACY_INSERT: &str =
    "INSERT INTO plugin_permission(plugin_id,permission,scope_id,granted,granted_at) \
     VALUES(?1,?2,'main',0,1)";
const DROP_DECLINED: &str = "ALTER TABLE plugin_permission DROP COLUMN declined";
/// 与历史迁移用例同类的部分表旧库：只有 `app_meta`，从 v17 往后迁移不会建 `plugin_permission`。
const PARTIAL_V17_DB: &str = "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
     INSERT INTO app_meta (key, value) VALUES ('schema_version', '17');";

fn plugin_permission_table_exists(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [TABLE_PLUGIN_PERMISSION],
        |row| row.get(0),
    )
    .unwrap()
}

fn declined_count(conn: &Connection) -> usize {
    conn.prepare("SELECT name FROM pragma_table_info('plugin_permission')")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(Result::unwrap)
        .filter(|name| name == COLUMN_PLUGIN_PERMISSION_DECLINED)
        .count()
}

fn declined_of(conn: &Connection, permission: &str) -> i64 {
    conn.query_row(
        "SELECT declined FROM plugin_permission WHERE permission=?1",
        [permission],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn legacy_table_gets_the_column_once_and_old_rows_read_as_not_declined() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(LEGACY_TABLE).unwrap();
    conn.execute(LEGACY_INSERT, ["p", "ui.window"]).unwrap();
    assert_eq!(declined_count(&conn), 0);

    ensure_declined_column(&conn).unwrap();
    ensure_declined_column(&conn).unwrap();

    assert_eq!(declined_count(&conn), 1);
    assert_eq!(declined_of(&conn, "ui.window"), 0);
}

#[test]
fn old_version_inserts_still_work_after_the_column_is_added() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(LEGACY_TABLE).unwrap();
    ensure_declined_column(&conn).unwrap();
    conn.execute(LEGACY_INSERT, ["p", "storage.kv"]).unwrap();
    assert_eq!(declined_of(&conn, "storage.kv"), 0);
}

#[test]
fn opening_user_db_adds_the_column_without_bumping_the_schema_version() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(declined_count(&conn), 1);
    conn.execute_batch(DROP_DECLINED).unwrap();
    drop(conn);
    // 删列改了 schema cookie：重新开库会再校验一次并补上列。
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(declined_count(&conn), 1);
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
}

#[test]
fn missing_table_is_skipped_without_creating_it() {
    let conn = Connection::open_in_memory().unwrap();
    ensure_declined_column(&conn).unwrap();
    assert!(!plugin_permission_table_exists(&conn));
}

#[test]
fn existing_table_that_cannot_take_the_column_is_an_error() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join(USER_DB_FILE);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(LEGACY_TABLE).unwrap();
    drop(conn);

    let read_only = OpenFlags::SQLITE_OPEN_READ_ONLY;
    let conn = Connection::open_with_flags(&db_path, read_only).unwrap();
    assert!(ensure_declined_column(&conn).is_err());
}

#[test]
fn partial_legacy_db_without_the_table_still_opens() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join(USER_DB_FILE);
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(PARTIAL_V17_DB).unwrap();
    drop(conn);

    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    assert!(!plugin_permission_table_exists(&conn));
}
