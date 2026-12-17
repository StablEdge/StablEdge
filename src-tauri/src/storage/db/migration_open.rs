//! 打开 SQLite 库并执行迁移链（从 `migration.rs` 拆出）。
//!
//! 单独成文件是为了给开库分段计时：11-30 的 Q-286 里 `user.db` 单次开库 300～900ms，全落在
//! 原来的 `open_migrate` 一段里，分不清是建连接（文件打开、杀软扫描）慢还是首次读版本（等读锁、
//! 恢复 wal-index）慢。

use super::migration::{read_schema_version, SQLITE_BUSY_TIMEOUT};
use super::phase_timing::PhaseTimer;
use rusqlite::Connection;
use std::path::Path;

/// 「建目录 + 建连接」一段。
pub const DB_OPEN_PHASE_CONNECT: &str = "connect";
/// 首次读 schema 版本（新连接的第一条语句：解析 schema、拿读锁）一段。
pub const DB_OPEN_PHASE_FIRST_READ: &str = "first_read";

/// 打开数据库并执行迁移链；`current_version` 为迁移完成后的目标版本。
pub fn open_and_migrate(
    db_path: &Path,
    current_version: u32,
    migrate_from: impl Fn(&Connection, u32) -> rusqlite::Result<()>,
) -> rusqlite::Result<Connection> {
    open_and_migrate_timed(db_path, current_version, None, migrate_from)
}

/// 同 [`open_and_migrate`]；给了 `timer` 就把建连接、首次读版本各记一段，迁移本身留给调用方记。
pub fn open_and_migrate_timed(
    db_path: &Path,
    current_version: u32,
    mut timer: Option<&mut PhaseTimer>,
    migrate_from: impl Fn(&Connection, u32) -> rusqlite::Result<()>,
) -> rusqlite::Result<Connection> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CANTOPEN),
                Some(format!("create parent {}: {e}", parent.display())),
            )
        })?;
    }
    let conn = Connection::open(db_path)?;
    conn.busy_timeout(SQLITE_BUSY_TIMEOUT)?;
    if let Some(timer) = timer.as_deref_mut() {
        timer.lap(DB_OPEN_PHASE_CONNECT);
    }
    let existing = read_schema_version(&conn)?;
    if let Some(timer) = timer {
        timer.lap(DB_OPEN_PHASE_FIRST_READ);
    }
    if existing > current_version {
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_MISMATCH),
            Some(format!(
                "database schema version {existing} is newer than supported version {current_version}"
            )),
        ));
    }
    if existing < current_version {
        migrate_from(&conn, existing)?;
    }
    let final_version = read_schema_version(&conn)?;
    debug_assert_eq!(
        final_version, current_version,
        "migration chain must reach target schema version"
    );
    Ok(conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::migration::write_schema_version;
    use std::time::Duration;
    use tempfile::tempdir;

    const WARN_AT: Duration = Duration::from_secs(3600);

    #[test]
    fn timed_open_records_connect_then_first_read() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("timed.db");
        let mut timer = PhaseTimer::start("test.db_open");
        let conn = open_and_migrate_timed(&path, 0, Some(&mut timer), |_, _| Ok(())).unwrap();
        drop(conn);
        let rendered = timer.render();
        let connect = format!("{DB_OPEN_PHASE_CONNECT}=");
        let first_read = format!(" {DB_OPEN_PHASE_FIRST_READ}=");
        assert!(rendered.starts_with(&connect), "{rendered}");
        assert!(rendered.contains(&first_read), "{rendered}");
        timer.finish(WARN_AT);
    }

    #[test]
    fn untimed_open_still_runs_the_migration_chain() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("untimed.db");
        let conn = open_and_migrate(&path, 1, |conn, current| {
            assert_eq!(current, 0);
            conn.execute_batch(&format!(
                "CREATE TABLE IF NOT EXISTS {} (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
                crate::storage::db::constants::TABLE_APP_META
            ))?;
            write_schema_version(conn, 1)
        })
        .unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 1);
    }
}
