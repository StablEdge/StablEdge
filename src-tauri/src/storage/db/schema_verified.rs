//! 开库契约校验的进程内去重。
//!
//! `verify_user_db_schema` 按表逐列查询，约两百多条 SQL；每次开库都跑一遍不必要。
//! 这里按库路径记住校验通过时的 SQLite `PRAGMA schema_version`：任何建表、删表、改列
//! 都会让它递增，库文件被替换（数据恢复回滚）时通常也会变，于是重新校验。重建的库会走
//! 迁移链，调用方在发生迁移时无条件重新校验，不依赖这里的判断。

use rusqlite::Connection;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

fn verified() -> &'static Mutex<HashMap<PathBuf, i64>> {
    static VERIFIED: OnceLock<Mutex<HashMap<PathBuf, i64>>> = OnceLock::new();
    VERIFIED.get_or_init(|| Mutex::new(HashMap::new()))
}

fn schema_cookie(conn: &Connection) -> rusqlite::Result<i64> {
    conn.pragma_query_value(None, "schema_version", |row| row.get(0))
}

/// 该路径在本进程已按当前 schema 校验过。
pub(super) fn is_current(conn: &Connection, db_path: &Path) -> rusqlite::Result<bool> {
    let cookie = schema_cookie(conn)?;
    Ok(verified()
        .lock()
        .map(|map| map.get(db_path) == Some(&cookie))
        .unwrap_or(false))
}

/// 校验通过后记下当前 schema 版本号。
pub(super) fn mark(conn: &Connection, db_path: &Path) -> rusqlite::Result<()> {
    let cookie = schema_cookie(conn)?;
    if let Ok(mut map) = verified().lock() {
        map.insert(db_path.to_path_buf(), cookie);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn schema_change_invalidates_mark() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("cookie.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE a (x INTEGER);").unwrap();
        assert!(!is_current(&conn, &path).unwrap());

        mark(&conn, &path).unwrap();
        assert!(is_current(&conn, &path).unwrap());

        conn.execute_batch("CREATE TABLE b (y INTEGER);").unwrap();
        assert!(!is_current(&conn, &path).unwrap());
    }
}
