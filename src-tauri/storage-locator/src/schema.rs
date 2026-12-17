//! 数据版本：本版本支持的最高 schema 与库内记录值的只读读取。

use std::path::Path;

use rusqlite::{Connection, OpenFlags, OptionalExtension};

/// 当前 `system.db` schema 版本。新增 system 迁移时在这里加一。
pub const SYSTEM_SCHEMA_VERSION: u32 = 10;
/// 当前 `user.db` schema 版本。新增 user 迁移时在这里加一。
pub const USER_SCHEMA_VERSION: u32 = 68;

/// 读 `app_meta.schema_version`；没有 `app_meta` 表或没有该键时视为 0（全新库）。
pub fn read_schema_version(conn: &Connection) -> Result<u32, String> {
    let has_meta = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_meta' LIMIT 1",
            [],
            |_| Ok(()),
        )
        .optional()
        .map_err(|error| format!("inspect app_meta: {error}"))?
        .is_some();
    if !has_meta {
        return Ok(0);
    }
    let raw = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key='schema_version'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| format!("read schema_version: {error}"))?;
    raw.as_deref()
        .unwrap_or("0")
        .parse::<u32>()
        .map_err(|error| format!("invalid schema_version: {error}"))
}

/// 以只读方式打开并读版本；文件不存在返回 `Ok(None)`。供不持有连接的调用方（安装器）使用。
pub fn read_schema_version_at(path: &Path) -> Result<Option<u32>, String> {
    if !path.is_file() {
        return Ok(None);
    }
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| format!("open read-only: {error}"))?;
    read_schema_version(&conn).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_meta_is_version_zero() {
        let conn = Connection::open_in_memory().unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 0);
    }

    #[test]
    fn reads_recorded_version_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("user.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE app_meta(key TEXT PRIMARY KEY, value TEXT);
             INSERT INTO app_meta VALUES('schema_version','57');",
        )
        .unwrap();
        drop(conn);
        assert_eq!(read_schema_version_at(&path).unwrap(), Some(57));
        assert_eq!(
            read_schema_version_at(&dir.path().join("none.db")).unwrap(),
            None
        );
    }
}
