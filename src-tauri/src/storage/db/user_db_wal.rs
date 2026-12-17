//! `user.db` 的 WAL 与同步级别设置。
//!
//! 只作用于 `user.db`：其他库仍走 [`super::migration::open_and_migrate`] 的默认 rollback
//! journal。放在迁移之后，是因为升级前快照在迁移回调里经源连接做，与日志模式无关；
//! 先迁移再切换，迁移失败时库保持原模式，旧版本照常可读。例外是空库：没有旧数据要保，
//! 迁移前就切（见 `user_schema::open_user_db_inner`），首建时每步提交不再 fsync。

use super::constants::{USER_DB_JOURNAL_MODE, USER_DB_JOURNAL_SIZE_LIMIT, USER_DB_SYNCHRONOUS};
use rusqlite::Connection;

/// 切到 WAL 并在 WAL 下把同步级别降到 NORMAL。
///
/// 切换失败（例如别的进程正持有旧模式下的锁，等满 busy_timeout 仍拿不到）不阻断开库：
/// 这次连接沿用原模式，下次开库再试；此时同步级别保持默认 FULL，不在非 WAL 下降级。
///
/// 先只读查询：库已是 WAL（稳态下每次开库都是）就不再发切换语句，省掉一次可能要等锁的
/// 模式变更；只有首次或库被换成非 WAL 文件（数据找回回滚）时才真正切换。
pub(super) fn apply(conn: &Connection) {
    let current = conn.pragma_query_value(None, "journal_mode", |row| row.get::<_, String>(0));
    let mode = match current {
        Ok(mode) if mode.eq_ignore_ascii_case(USER_DB_JOURNAL_MODE) => Ok(mode),
        _ => conn.pragma_update_and_check(None, "journal_mode", USER_DB_JOURNAL_MODE, |row| {
            row.get::<_, String>(0)
        }),
    };
    match mode {
        Ok(mode) if mode.eq_ignore_ascii_case(USER_DB_JOURNAL_MODE) => {
            if let Err(error) = conn.pragma_update(None, "synchronous", USER_DB_SYNCHRONOUS) {
                tracing::warn!(%error, "user.db synchronous pragma failed");
            }
            limit_wal(conn);
        }
        Ok(mode) => tracing::warn!(%mode, "user.db journal mode stayed non-WAL"),
        Err(error) => tracing::warn!(%error, "user.db journal mode switch failed"),
    }
}

/// 空库（还没有 `app_meta`）读到的 schema 版本，见 `migration::read_schema_version`。
const FRESH_SCHEMA_VERSION: u32 = 0;

/// 迁移前调用：空库（首建）先切 WAL + NORMAL 再迁移。默认 rollback journal + FULL 下每一步提交都要
/// fsync，机械盘上从 v1 迁到最新要 6 秒多；WAL + NORMAL 下提交不 fsync。每步仍是带版本号的原子事务，
/// 断电最多丢掉末尾几步、下次开库接着迁，不会留下半截 schema。已有的库不动，照旧迁移完再切。
pub(super) fn apply_if_fresh(conn: &Connection, current_version: u32) {
    if current_version == FRESH_SCHEMA_VERSION {
        apply(conn);
    }
}

/// 设 `journal_size_limit`；开库时 -wal 已经超过上限（上次的大事务或长读挡住了截断）就做一次
/// TRUNCATE checkpoint 把它收回来。两步都不阻断开库：失败只记日志，下次开库再试。
fn limit_wal(conn: &Connection) {
    if let Err(error) = conn.pragma_update(None, "journal_size_limit", USER_DB_JOURNAL_SIZE_LIMIT) {
        tracing::warn!(%error, "user.db journal_size_limit pragma failed");
    }
    truncate_wal_over(conn, USER_DB_JOURNAL_SIZE_LIMIT as u64);
}

/// -wal 文件超过 `limit` 字节时做一次 TRUNCATE checkpoint；没超、内存库或读不到文件时什么也不做。
fn truncate_wal_over(conn: &Connection, limit: u64) {
    let oversized = conn
        .path()
        .filter(|path| !path.is_empty())
        .and_then(|path| std::fs::metadata(format!("{path}-wal")).ok())
        .is_some_and(|meta| meta.len() > limit);
    if !oversized {
        return;
    }
    // 结果第一列：0 = 截断完成，1 = 有读事务挡着（这次没截，下次开库再试）。
    match conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
        row.get::<_, i64>(0)
    }) {
        Ok(0) => tracing::info!("user.db oversized wal truncated"),
        Ok(_) => tracing::warn!("user.db wal truncate blocked by a reader"),
        Err(error) => tracing::warn!(%error, "user.db wal truncate failed"),
    }
}

/// `PRAGMA synchronous` 读回的 NORMAL 数值；只有测试读回校验，生产代码只写不读。
#[cfg(test)]
const SQLITE_SYNCHRONOUS_NORMAL: i64 = 1;

/// 当前连接是否处于 WAL + NORMAL。
#[cfg(test)]
pub(super) fn is_wal_normal(conn: &Connection) -> rusqlite::Result<bool> {
    let mode = conn.pragma_query_value(None, "journal_mode", |row| row.get::<_, String>(0))?;
    let sync = conn.pragma_query_value(None, "synchronous", |row| row.get::<_, i64>(0))?;
    Ok(mode.eq_ignore_ascii_case(USER_DB_JOURNAL_MODE) && sync == SQLITE_SYNCHRONOUS_NORMAL)
}

#[cfg(test)]
#[path = "user_db_wal_tests.rs"]
mod tests;
