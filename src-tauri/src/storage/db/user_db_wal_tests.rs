use super::*;
use crate::storage::db::constants::USER_DB_FILE;
use crate::storage::db::open_user_db;
use crate::storage::db::upgrade_backup;
use crate::storage::db::user_schema::{
    needs_data_conversion, runtime_get, runtime_set, USER_SCHEMA_VERSION,
};
use rusqlite::OpenFlags;
use tempfile::tempdir;

const KEY: &str = "wal_probe";
const VALUE: &str = "kept-in-wal";

/// 打开库并写一条不 checkpoint 的数据：返回的连接要一直持有，WAL 里的内容才不会被合回主库。
fn db_with_uncheckpointed_row(root: &std::path::Path) -> Connection {
    let conn = open_user_db(root).unwrap();
    conn.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
    runtime_set(&conn, KEY, VALUE).unwrap();
    let wal = root.join(format!("{USER_DB_FILE}-wal"));
    assert!(std::fs::metadata(&wal).unwrap().len() > 0);
    conn
}

fn read_only(path: &std::path::Path) -> Connection {
    Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .unwrap()
}

#[test]
fn open_user_db_switches_to_wal_with_normal_sync() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert!(is_wal_normal(&conn).unwrap());
}

#[test]
fn every_connection_caps_the_wal_size() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let limit: i64 = conn
        .pragma_query_value(None, "journal_size_limit", |row| row.get(0))
        .unwrap();
    assert_eq!(limit, USER_DB_JOURNAL_SIZE_LIMIT);
}

#[test]
fn oversized_wal_is_truncated_and_rows_stay_readable() {
    let dir = tempdir().unwrap();
    let writer = db_with_uncheckpointed_row(dir.path());
    let wal = dir.path().join(format!("{USER_DB_FILE}-wal"));
    // 低于上限不动：-wal 仍有内容。
    truncate_wal_over(&writer, u64::MAX);
    assert!(std::fs::metadata(&wal).unwrap().len() > 0);
    // 超过上限（这里把上限压到 0）就截断，写回主库的数据照常可读。
    truncate_wal_over(&writer, 0);
    assert_eq!(std::fs::metadata(&wal).unwrap().len(), 0);
    let reader = open_user_db(dir.path()).unwrap();
    assert_eq!(runtime_get(&reader, KEY).unwrap().as_deref(), Some(VALUE));
}

#[test]
fn wal_mode_is_persisted_and_reapplied_on_reopen() {
    let dir = tempdir().unwrap();
    drop(open_user_db(dir.path()).unwrap());
    let raw = Connection::open(dir.path().join(USER_DB_FILE)).unwrap();
    let mode: String = raw
        .pragma_query_value(None, "journal_mode", |row| row.get(0))
        .unwrap();
    assert!(mode.eq_ignore_ascii_case(USER_DB_JOURNAL_MODE));
    drop(raw);
    let conn = open_user_db(dir.path()).unwrap();
    assert!(is_wal_normal(&conn).unwrap());
}

#[test]
fn concurrent_connection_sees_committed_rows_still_in_wal() {
    let dir = tempdir().unwrap();
    let _writer = db_with_uncheckpointed_row(dir.path());
    let reader = open_user_db(dir.path()).unwrap();
    assert_eq!(runtime_get(&reader, KEY).unwrap().as_deref(), Some(VALUE));
}

#[test]
fn read_only_probe_reads_uncheckpointed_wal() {
    let dir = tempdir().unwrap();
    let _writer = db_with_uncheckpointed_row(dir.path());
    let probe = read_only(&dir.path().join(USER_DB_FILE));
    assert_eq!(runtime_get(&probe, KEY).unwrap().as_deref(), Some(VALUE));
    assert_eq!(
        crate::storage::db::migration::read_schema_version(&probe).unwrap(),
        USER_SCHEMA_VERSION
    );
    assert!(!needs_data_conversion(dir.path()));
}

#[test]
fn upgrade_snapshot_includes_wal_content_and_is_single_file() {
    let dir = tempdir().unwrap();
    let writer = db_with_uncheckpointed_row(dir.path());
    let backups = dir.path().join(upgrade_backup::UPGRADE_BACKUPS_DIR);
    let snapshot = upgrade_backup::snapshot(&writer, &backups, USER_DB_FILE, 48, 49).unwrap();
    let copy = read_only(&snapshot);
    assert_eq!(runtime_get(&copy, KEY).unwrap().as_deref(), Some(VALUE));
    let mode: String = copy
        .pragma_query_value(None, "journal_mode", |row| row.get(0))
        .unwrap();
    assert!(mode.eq_ignore_ascii_case("delete"));
    drop(copy);
    // 快照只改副本的日志模式，源库仍是 WAL。
    assert!(is_wal_normal(&writer).unwrap());
}

#[test]
fn vacuum_into_snapshot_includes_wal_content() {
    let dir = tempdir().unwrap();
    let _writer = db_with_uncheckpointed_row(dir.path());
    let out = tempdir().unwrap();
    let target = out.path().join(USER_DB_FILE);
    let source = read_only(&dir.path().join(USER_DB_FILE));
    let target_path = target.to_string_lossy().replace('\\', "/");
    source
        .execute("VACUUM INTO ?1", [target_path.as_str()])
        .unwrap();
    drop(source);
    let copy = read_only(&target);
    assert_eq!(runtime_get(&copy, KEY).unwrap().as_deref(), Some(VALUE));
}

#[test]
fn closing_last_connection_checkpoints_and_leaves_main_file_complete() {
    let dir = tempdir().unwrap();
    drop(db_with_uncheckpointed_row(dir.path()));
    let wal = dir.path().join(format!("{USER_DB_FILE}-wal"));
    assert!(!wal.exists() || std::fs::metadata(&wal).unwrap().len() == 0);
    let copied = tempdir().unwrap();
    std::fs::copy(
        dir.path().join(USER_DB_FILE),
        copied.path().join(USER_DB_FILE),
    )
    .unwrap();
    let copy = read_only(&copied.path().join(USER_DB_FILE));
    assert_eq!(runtime_get(&copy, KEY).unwrap().as_deref(), Some(VALUE));
}

fn journal_mode(conn: &Connection) -> String {
    conn.pragma_query_value(None, "journal_mode", |row| row.get(0))
        .unwrap()
}

#[test]
fn fresh_db_switches_to_wal_before_migration() {
    let dir = tempdir().unwrap();
    let conn = Connection::open(dir.path().join(USER_DB_FILE)).unwrap();
    apply_if_fresh(&conn, 0);
    assert!(is_wal_normal(&conn).unwrap());
}

#[test]
fn existing_db_keeps_its_journal_until_migrated() {
    let dir = tempdir().unwrap();
    let conn = Connection::open(dir.path().join(USER_DB_FILE)).unwrap();
    conn.execute_batch("CREATE TABLE probe(x INTEGER);")
        .unwrap();
    apply_if_fresh(&conn, 48);
    assert!(journal_mode(&conn).eq_ignore_ascii_case("delete"));
}

#[test]
fn fresh_open_reaches_latest_schema_in_wal() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let version = crate::storage::db::migration::read_schema_version(&conn).unwrap();
    assert_eq!(version, USER_SCHEMA_VERSION);
    assert!(is_wal_normal(&conn).unwrap());
    drop(conn);
    // 第二次开库不再迁移，仍是最新版本。
    let again = open_user_db(dir.path()).unwrap();
    let version = crate::storage::db::migration::read_schema_version(&again).unwrap();
    assert_eq!(version, USER_SCHEMA_VERSION);
}
