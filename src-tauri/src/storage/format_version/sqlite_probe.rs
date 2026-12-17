//! 持久化格式探针的只读 SQLite 读法：热日志回滚、只读 quick_check 与 FTS5 只读限制的兜底检查。

use rusqlite::{Connection, OpenFlags};
use std::path::Path;

fn is_readonly_fts_check_limitation(message: &str) -> bool {
    message.contains("unable to validate the inverted index for FTS5 table")
        && message.contains("attempt to write a readonly database")
}

fn check_non_virtual_tables(conn: &Connection) -> Result<(), String> {
    let table_names = {
        let mut statement = conn
            .prepare(
                "SELECT name
                   FROM sqlite_schema
                  WHERE type = 'table'
                    AND name NOT LIKE 'sqlite_%'
                    AND COALESCE(UPPER(LTRIM(sql)), '') NOT LIKE 'CREATE VIRTUAL TABLE%'",
            )
            .map_err(|error| format!("prepare table inventory: {error}"))?;
        let names = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| format!("read table inventory: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("decode table inventory: {error}"))?;
        names
    };

    for table_name in table_names {
        // PRAGMA does not accept bound parameters. Quote as a SQL string literal; table names
        // originate from sqlite_schema and may still contain apostrophes.
        let quoted = table_name.replace('\'', "''");
        let sql = format!("PRAGMA quick_check('{quoted}')");
        let mut statement = conn
            .prepare(&sql)
            .map_err(|error| format!("prepare quick_check({table_name}): {error}"))?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| format!("run quick_check({table_name}): {error}"))?;
        for row in rows {
            let result =
                row.map_err(|error| format!("decode quick_check({table_name}): {error}"))?;
            if result != "ok" {
                return Err(format!("quick_check({table_name})={result}"));
            }
        }
    }
    Ok(())
}

pub(super) fn open_read_only(path: &Path) -> rusqlite::Result<Connection> {
    Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
}

/// A process killed mid-transaction leaves a hot rollback journal that only a writable connection
/// can roll back; until then every read-only read fails with `SQLITE_READONLY_ROLLBACK`, so the
/// probe would refuse every later launch. Rolling back discards only the uncommitted transaction,
/// exactly what the first read-write open would do.
pub(super) fn roll_back_hot_journal(path: &Path, domain_id: &str) -> rusqlite::Result<()> {
    let probe = open_read_only(path)?;
    let hot = matches!(
        probe.query_row("SELECT count(*) FROM sqlite_schema", [], |row| row.get::<_, i64>(0)),
        Err(rusqlite::Error::SqliteFailure(error, _))
            if error.extended_code == rusqlite::ffi::SQLITE_READONLY_ROLLBACK
    );
    drop(probe);
    if !hot {
        return Ok(());
    }
    tracing::warn!(
        domain = domain_id,
        "rolling back a transaction interrupted by a previous run"
    );
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(crate::storage::db::busy::SQLITE_BUSY_TIMEOUT)?;
    conn.query_row("SELECT count(*) FROM sqlite_schema", [], |row| {
        row.get::<_, i64>(0)
    })?;
    Ok(())
}

pub(super) fn read_only_quick_check(conn: &Connection) -> Result<(), String> {
    let quick_check = conn
        .query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0))
        .map_err(|error| format!("quick_check failed: {error}"))?;
    if quick_check == "ok" {
        return Ok(());
    }
    if is_readonly_fts_check_limitation(&quick_check) {
        // SQLite's global quick_check invokes the FTS5 virtual-table integrity hook. That hook
        // uses an internal INSERT control command and therefore reports SQLITE_READONLY even
        // when the index is healthy. Keep the preflight read-only and check every physical table,
        // including FTS shadow tables, while skipping only the virtual table wrapper.
        return check_non_virtual_tables(conn);
    }
    Err(format!("quick_check={quick_check}"))
}
