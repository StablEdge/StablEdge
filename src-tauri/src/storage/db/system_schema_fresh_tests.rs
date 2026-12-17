//! `system.db` v1–v8 并进一个事务后的首建与续迁。

use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::SYSTEM_DB_FILE;
use tempfile::tempdir;

fn table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name=?1",
        [name],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn batched_steps_cover_v1_to_v8_in_order() {
    let versions: Vec<u32> = BATCHED_STEPS.iter().map(|(version, _)| *version).collect();
    assert_eq!(versions, (1..=8).collect::<Vec<_>>());
    assert_eq!(BATCHED_STEPS_LAST_VERSION, 8);
}

#[test]
fn fresh_db_reaches_latest_version() {
    let dir = tempdir().unwrap();
    let conn = open_system_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), SYSTEM_SCHEMA_VERSION);
    assert!(table_exists(&conn, "user"));
    assert!(table_exists(&conn, "identity_scope_alias_v2"));
}

/// 合并事务里任何一步失败，整库回到进来时的 v0（连 v1 建的 app_meta 都不留），排除原因后下次能重来。
#[test]
fn failed_batch_rolls_back_to_v0_and_retries() {
    let dir = tempdir().unwrap();
    let path = dir.path().join(SYSTEM_DB_FILE);
    {
        // v3 要给 user 加 username 列；预先放一张已有该列的 user 表，让 v3 在事务中途报 duplicate column。
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE user(user_id TEXT PRIMARY KEY, username TEXT);")
            .unwrap();
    }
    assert!(open_system_db(dir.path()).is_err());
    {
        let conn = Connection::open(&path).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 0);
        assert!(!table_exists(&conn, "app_meta"));
        assert!(!table_exists(&conn, "device"));
        conn.execute_batch("DROP TABLE user;").unwrap();
    }
    let conn = open_system_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), SYSTEM_SCHEMA_VERSION);
}

/// 旧版本逐条提交、停在中间版本的库：只补后面的步骤，最终和首建一致。
#[test]
fn db_left_at_middle_version_continues_from_there() {
    let dir = tempdir().unwrap();
    let path = dir.path().join(SYSTEM_DB_FILE);
    {
        let conn = Connection::open(&path).unwrap();
        for (version, sql) in BATCHED_STEPS.iter().take(4) {
            conn.execute_batch(sql).unwrap();
            write_schema_version(&conn, *version).unwrap();
        }
    }
    let conn = open_system_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), SYSTEM_SCHEMA_VERSION);

    let fresh_dir = tempdir().unwrap();
    let fresh = open_system_db(fresh_dir.path()).unwrap();
    let schema = |conn: &Connection| -> Vec<String> {
        let mut statement = conn
            .prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name")
            .unwrap();
        statement
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<String>>>()
            .unwrap()
    };
    assert_eq!(schema(&conn), schema(&fresh));
}
