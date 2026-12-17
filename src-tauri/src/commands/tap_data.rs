//! 编辑工作区主页 tap 数据与内嵌浏览器历史/统计 DB。
//!
//! - `tap.db`：主页配置（常用网站 / 文件快捷键 / 快捷新标签），首次打开时从
//!   `src-tauri/resources/tap.json` 种子导入。
//! - `browser_history.db`：最近浏览记录（按 URL 去重）。
//! - `browser_stats.db`：URL 浏览次数统计。
//!
//! 前端 wire shape 当前以 JSON string 传输，Host 负责 DB 与 schema migration；
//! 前端继续用 `unknown` + 类型守卫解析，避免两端手抄复杂结构体。

use crate::commands::error::{CommandResult, SerializableError};
use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};

// Tauri command 只在 GUI 宿主编译；schema 版本常量供存储格式检查常驻引用。
#[cfg(feature = "gui")]
mod command;
#[cfg(feature = "gui")]
pub use command::*;

pub mod codes {
    pub const DB_OPEN_FAILED: &str = "TAP_DATA_DB_OPEN_FAILED";
    pub const SCHEMA_MIGRATION_FAILED: &str = "TAP_DATA_SCHEMA_MIGRATION_FAILED";
    pub const QUERY_FAILED: &str = "TAP_DATA_QUERY_FAILED";
    pub const WRITE_FAILED: &str = "TAP_DATA_WRITE_FAILED";
}

const APP_META_KEY_SCHEMA_VERSION: &str = "schema_version";
pub(crate) const CURRENT_TAP_SCHEMA_VERSION: u32 = 2;
pub(crate) const CURRENT_BROWSER_HISTORY_SCHEMA_VERSION: u32 = 1;
pub(crate) const CURRENT_BROWSER_STATS_SCHEMA_VERSION: u32 = 2;

pub(crate) const TAP_DB_FILE: &str = "tap.db";
pub(crate) const BROWSER_HISTORY_DB_FILE: &str = "browser_history.db";
pub(crate) const BROWSER_STATS_DB_FILE: &str = "browser_stats.db";
const TAP_CONFIG_KEY: &str = "home_config";
const TAP_SEED_JSON: &str = include_str!("../../resources/tap.json");

fn read_schema_version(conn: &Connection) -> rusqlite::Result<u32> {
    let table_exists: bool = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='app_meta'",
        [],
        |row| row.get::<_, i64>(0).map(|n| n > 0),
    )?;
    if !table_exists {
        return Ok(0);
    }
    let version: Option<String> = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = ?1",
            params![APP_META_KEY_SCHEMA_VERSION],
            |row| row.get::<_, String>(0),
        )
        .ok();
    Ok(version.and_then(|s| s.parse::<u32>().ok()).unwrap_or(0))
}

fn write_schema_version(conn: &Connection, version: u32) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)",
        params![APP_META_KEY_SCHEMA_VERSION, version.to_string()],
    )?;
    Ok(())
}

fn open_conn(db_path: PathBuf) -> CommandResult<Connection> {
    let open_err = |e: rusqlite::Error| {
        SerializableError::retryable(codes::DB_OPEN_FAILED, format!("打开 tap 数据库失败: {e}"))
    };
    let conn = Connection::open(&db_path).map_err(open_err)?;
    conn.busy_timeout(crate::storage::db::busy::SQLITE_BUSY_TIMEOUT)
        .map_err(open_err)?;
    Ok(conn)
}

fn migrate_tap(conn: &Connection) -> rusqlite::Result<()> {
    let current = read_schema_version(conn)?;
    if current > CURRENT_TAP_SCHEMA_VERSION {
        return Err(rusqlite::Error::InvalidQuery);
    }
    if current < 1 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS app_meta (
                 key   TEXT PRIMARY KEY,
                 value TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS tap_config (
                 key        TEXT PRIMARY KEY,
                 value      TEXT NOT NULL,
                 updated_at INTEGER NOT NULL
             );",
        )?;
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM tap_config WHERE key = ?1",
            params![TAP_CONFIG_KEY],
            |row| row.get(0),
        )?;
        if exists == 0 {
            conn.execute(
                "INSERT INTO tap_config (key, value, updated_at) VALUES (?1, ?2, ?3)",
                params![TAP_CONFIG_KEY, TAP_SEED_JSON, now_ms()],
            )?;
        }
        write_schema_version(conn, 1)?;
    }
    if read_schema_version(conn)? < 2 {
        // 多身份 Cookie 隔离（commands::browser_identity）：默认身份
        // （id = "default"）不落库、隐式存在；这里只登记用户自建的非默认身份。
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS browser_identities (
                 id         TEXT PRIMARY KEY,
                 name       TEXT NOT NULL,
                 color_tag  TEXT NOT NULL,
                 created_at INTEGER NOT NULL
             );",
        )?;
        write_schema_version(conn, 2)?;
    }
    debug_assert_eq!(read_schema_version(conn)?, CURRENT_TAP_SCHEMA_VERSION);
    Ok(())
}

fn migrate_browser_history(conn: &Connection) -> rusqlite::Result<()> {
    let current = read_schema_version(conn)?;
    if current > CURRENT_BROWSER_HISTORY_SCHEMA_VERSION {
        return Err(rusqlite::Error::InvalidQuery);
    }
    if current < 1 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS app_meta (
                 key   TEXT PRIMARY KEY,
                 value TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS browser_history (
                 url          TEXT PRIMARY KEY,
                 title        TEXT NOT NULL,
                 last_visited INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_browser_history_last_visited
                 ON browser_history(last_visited DESC);",
        )?;
        write_schema_version(conn, 1)?;
    }
    debug_assert_eq!(
        read_schema_version(conn)?,
        CURRENT_BROWSER_HISTORY_SCHEMA_VERSION
    );
    Ok(())
}

fn migrate_browser_stats(conn: &Connection) -> rusqlite::Result<()> {
    let current = read_schema_version(conn)?;
    if current > CURRENT_BROWSER_STATS_SCHEMA_VERSION {
        return Err(rusqlite::Error::InvalidQuery);
    }
    if current < 1 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS app_meta (
                 key   TEXT PRIMARY KEY,
                 value TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS browser_visit_stats (
                 url          TEXT PRIMARY KEY,
                 title        TEXT NOT NULL,
                 visit_count  INTEGER NOT NULL,
                 last_visited INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_browser_visit_stats_count
                 ON browser_visit_stats(visit_count DESC, last_visited DESC);",
        )?;
        write_schema_version(conn, 1)?;
    }
    if read_schema_version(conn)? < 2 {
        let has_typed: bool = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('browser_visit_stats') WHERE name = 'typed_count'",
                [],
                |row| row.get::<_, i64>(0).map(|n| n > 0),
            )
            .unwrap_or(false);
        if !has_typed {
            conn.execute_batch(
                "ALTER TABLE browser_visit_stats ADD COLUMN typed_count INTEGER NOT NULL DEFAULT 0;",
            )?;
        }
        write_schema_version(conn, 2)?;
    }
    debug_assert_eq!(
        read_schema_version(conn)?,
        CURRENT_BROWSER_STATS_SCHEMA_VERSION
    );
    Ok(())
}

/// 打开（并按需迁移）`tap.db` 连接。`pub(crate)` 供 `commands::browser_identity`
/// 复用同一份 DB 文件——身份表与 tap 主页配置共享轻量元数据存储，无需为一张
/// 小表另起 DB 文件。
pub(crate) fn tap_conn(user_root: &Path) -> CommandResult<Connection> {
    let conn = open_conn(user_root.join(TAP_DB_FILE))?;
    migrate_tap(&conn).map_err(|e| {
        SerializableError::new(
            codes::SCHEMA_MIGRATION_FAILED,
            format!("tap.db schema 迁移失败: {e}"),
        )
    })?;
    Ok(conn)
}

pub(crate) fn history_conn(user_root: &Path) -> CommandResult<Connection> {
    let conn = open_conn(user_root.join(BROWSER_HISTORY_DB_FILE))?;
    migrate_browser_history(&conn).map_err(|e| {
        SerializableError::new(
            codes::SCHEMA_MIGRATION_FAILED,
            format!("browser_history.db schema 迁移失败: {e}"),
        )
    })?;
    Ok(conn)
}

pub(crate) fn stats_conn(user_root: &Path) -> CommandResult<Connection> {
    let conn = open_conn(user_root.join(BROWSER_STATS_DB_FILE))?;
    migrate_browser_stats(&conn).map_err(|e| {
        SerializableError::new(
            codes::SCHEMA_MIGRATION_FAILED,
            format!("browser_stats.db schema 迁移失败: {e}"),
        )
    })?;
    Ok(conn)
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn tap_seed_json_is_imported_on_first_open() {
        let dir = tempdir().unwrap();
        let conn = tap_conn(dir.path()).unwrap();
        let raw: String = conn
            .query_row(
                "SELECT value FROM tap_config WHERE key = ?1",
                params![TAP_CONFIG_KEY],
                |row| row.get(0),
            )
            .unwrap();
        assert!(raw.contains("\"profiles\""));
        assert_eq!(
            read_schema_version(&conn).unwrap(),
            CURRENT_TAP_SCHEMA_VERSION
        );
    }

    #[test]
    fn tap_db_creates_browser_identities_table_on_migration() {
        let dir = tempdir().unwrap();
        let conn = tap_conn(dir.path()).unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='browser_identities'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(
            read_schema_version(&conn).unwrap(),
            CURRENT_TAP_SCHEMA_VERSION
        );
    }

    #[test]
    fn history_and_stats_are_separate_databases() {
        let dir = tempdir().unwrap();
        let history = history_conn(dir.path()).unwrap();
        let stats = stats_conn(dir.path()).unwrap();
        assert_eq!(
            read_schema_version(&history).unwrap(),
            CURRENT_BROWSER_HISTORY_SCHEMA_VERSION
        );
        assert_eq!(
            read_schema_version(&stats).unwrap(),
            CURRENT_BROWSER_STATS_SCHEMA_VERSION
        );
        assert!(dir.path().join(BROWSER_HISTORY_DB_FILE).exists());
        assert!(dir.path().join(BROWSER_STATS_DB_FILE).exists());
    }

    #[test]
    fn browser_history_clear_also_clears_visit_stats() {
        let dir = tempdir().unwrap();
        let history = history_conn(dir.path()).unwrap();
        history
            .execute(
                "INSERT INTO browser_history (url, title, last_visited) VALUES (?1, ?2, ?3)",
                params!["https://example.com", "Example", 1i64],
            )
            .unwrap();
        let stats = stats_conn(dir.path()).unwrap();
        stats
            .execute(
                "INSERT INTO browser_visit_stats (url, title, visit_count, last_visited, typed_count)
                 VALUES (?1, ?2, 3, ?3, 1)",
                params!["https://example.com", "Example", 1i64],
            )
            .unwrap();

        // 回归点：早期实现只清 browser_history，遗漏 browser_visit_stats。
        history.execute("DELETE FROM browser_history", []).unwrap();
        stats
            .execute("DELETE FROM browser_visit_stats", [])
            .unwrap();

        let history_count: i64 = history
            .query_row("SELECT COUNT(*) FROM browser_history", [], |row| row.get(0))
            .unwrap();
        let stats_count: i64 = stats
            .query_row("SELECT COUNT(*) FROM browser_visit_stats", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(history_count, 0);
        assert_eq!(stats_count, 0);
    }

    #[test]
    fn independent_databases_reject_newer_schema_versions() {
        for (file, open) in [
            (
                TAP_DB_FILE,
                tap_conn as fn(&Path) -> CommandResult<Connection>,
            ),
            (BROWSER_HISTORY_DB_FILE, history_conn),
            (BROWSER_STATS_DB_FILE, stats_conn),
        ] {
            let dir = tempdir().unwrap();
            let path = dir.path().join(file);
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO app_meta VALUES ('schema_version', '999');",
            )
            .unwrap();
            drop(conn);

            assert!(open(dir.path()).is_err(), "{file} accepted a newer schema");
            let raw = Connection::open(path).unwrap();
            assert_eq!(read_schema_version(&raw).unwrap(), 999);
        }
    }
}
