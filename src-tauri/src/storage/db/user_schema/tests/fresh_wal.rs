//! 空库首建先切 WAL 再迁移：中途停下（断电丢掉末尾几步、进程被杀）后下次接着迁；已有版本的库不走快路。

use super::*;
use crate::storage::db::constants::USER_DB_FILE;
use crate::storage::db::user_db_wal::apply_if_fresh;

/// 中途停下的版本：首建跑到这里就停（v28 起的步骤自带事务，前面的经 `atomic` 包事务）。
const STOPPED_AT: u32 = 30;

fn journal_mode(conn: &Connection) -> String {
    conn.pragma_query_value(None, "journal_mode", |row| row.get(0))
        .unwrap()
}

fn schema_sql(conn: &Connection) -> Vec<String> {
    let mut statement = conn
        .prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name")
        .unwrap();
    statement
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<String>>>()
        .unwrap()
}

#[test]
fn fresh_build_stopped_midway_resumes_to_same_schema() {
    let root = tempdir().unwrap();
    {
        let raw = Connection::open(root.path().join(USER_DB_FILE)).unwrap();
        apply_if_fresh(&raw, read_schema_version(&raw).unwrap());
        assert!(journal_mode(&raw).eq_ignore_ascii_case("wal"));
        migrate_user_db(&raw, 0, STOPPED_AT).unwrap();
        assert_eq!(read_schema_version(&raw).unwrap(), STOPPED_AT);
    }
    let resumed = open_user_db(root.path()).unwrap();
    assert_eq!(read_schema_version(&resumed).unwrap(), USER_SCHEMA_VERSION);

    let fresh_root = tempdir().unwrap();
    let fresh = open_user_db(fresh_root.path()).unwrap();
    assert_eq!(schema_sql(&resumed), schema_sql(&fresh));
}

#[test]
fn db_with_partial_versions_keeps_journal_until_migrated() {
    let root = tempdir().unwrap();
    let raw = Connection::open(root.path().join(USER_DB_FILE)).unwrap();
    migrate_user_db(&raw, 0, STOPPED_AT).unwrap();
    let current = read_schema_version(&raw).unwrap();
    assert_eq!(current, STOPPED_AT);
    apply_if_fresh(&raw, current);
    assert!(journal_mode(&raw).eq_ignore_ascii_case("delete"));
}
