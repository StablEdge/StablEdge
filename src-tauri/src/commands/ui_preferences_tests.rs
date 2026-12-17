//! P4-2 schema migration 行为级回归。
//!
//! 测试矩阵：
//!
//! 1. **空库**：首次启动 → 两张表都建好、`schema_version=1`。
//! 2. **旧库**（只有 `preferences` + 历史数据）：升级后 `app_meta` 出现，
//!    `schema_version=1`，已有数据**保留**。
//! 3. **幂等**：连续两次 `open_db` 不抛错、不重建已有行。

use super::*;
use rusqlite::Connection;
use tempfile::tempdir;

fn open(user_root: &Path) -> Connection {
    super::open_db(user_root).expect("open_db should succeed")
}

fn read_version(conn: &Connection) -> u32 {
    super::read_schema_version(conn).expect("read schema_version")
}

fn table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
        params![name],
        |row| row.get::<_, i64>(0).map(|n| n > 0),
    )
    .unwrap()
}

#[test]
fn open_db_on_fresh_dir_creates_v1_schema() {
    let dir = tempdir().unwrap();
    let conn = open(dir.path());

    assert!(table_exists(&conn, "preferences"));
    assert!(table_exists(&conn, "app_meta"));
    assert_eq!(read_version(&conn), 1);
}

#[test]
fn open_db_is_idempotent_when_called_twice() {
    let dir = tempdir().unwrap();

    // 第一次：建表 + 写入 schema_version=1。
    {
        let _ = open(dir.path());
    }

    // 第二次：必须不抛错，且 schema_version 仍然是 1。
    let conn = open(dir.path());
    assert_eq!(read_version(&conn), 1);

    // 同时写一条 preferences 行，再开一次连接，确认数据保留。
    conn.execute(
        "INSERT OR REPLACE INTO preferences (key, value) VALUES (?1, ?2)",
        params!["lang", "zh-CN"],
    )
    .unwrap();
    drop(conn);

    let conn2 = open(dir.path());
    let value: String = conn2
        .query_row(
            "SELECT value FROM preferences WHERE key = ?1",
            params!["lang"],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(value, "zh-CN");
    assert_eq!(read_version(&conn2), 1);
}

/// **关键不变量**：只有 `preferences` 表的 v0 旧库，`open_db` 升级后
/// `app_meta` 出现，`preferences` 已有数据**完整保留**。
#[test]
fn open_db_preserves_legacy_preferences_data_on_upgrade() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join("ui_prefs.db");

    // 模拟 v0 旧库：只建 `preferences`，不建 `app_meta`。
    {
        let raw = Connection::open(&db_path).unwrap();
        raw.execute_batch(
            "CREATE TABLE preferences (\n                     key TEXT PRIMARY KEY,\n                     value TEXT NOT NULL\n                 );",
        )
        .unwrap();
        raw.execute(
            "INSERT INTO preferences (key, value) VALUES (?1, ?2)",
            params!["theme", "dark"],
        )
        .unwrap();
    }

    // 升级路径：open_db 必须保留 theme=dark，并补齐 app_meta。
    let conn = open(dir.path());
    assert!(table_exists(&conn, "preferences"));
    assert!(table_exists(&conn, "app_meta"));
    assert_eq!(read_version(&conn), 1);

    let value: String = conn
        .query_row(
            "SELECT value FROM preferences WHERE key = ?1",
            params!["theme"],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        value, "dark",
        "legacy preferences row must survive migration"
    );
}

/// **schema 版本号语义锁**：常量值漂移会让 `read_schema_version`
/// 比较错档，加一条值锁防止有人无意改。
#[test]
fn current_schema_version_lock_value() {
    assert_eq!(CURRENT_SCHEMA_VERSION, 1);
    assert_eq!(APP_META_KEY_SCHEMA_VERSION, "schema_version");
}

#[test]
fn newer_schema_fails_closed_without_rewriting_version() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join("ui_prefs.db");
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('schema_version', '999');",
    )
    .unwrap();
    drop(conn);

    assert!(super::open_db(dir.path()).is_err());
    let raw = Connection::open(db_path).unwrap();
    assert_eq!(read_version(&raw), 999);
}
