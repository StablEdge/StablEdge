//! `issues.db` 的 WAL 与同步级别（Q-49，照搬 `storage::db::user_db_wal` 的做法）。
//!
//! 默认的 rollback journal 下读写互斥：gate 的只读检查要等写事务提交，写事务也要等读完。
//! WAL 下读不阻塞写、写不阻塞读。日志模式持久化在库文件里，只需切一次；同步级别按连接生效，
//! 每次开库都设。
//!
//! 切换放在迁移之后、记「已迁移」标记之前（`store::migrate_once` 里）：
//! - 升级前快照经源连接用 SQLite 备份接口做（`upgrade_backup::snapshot`），本来就含 WAL 里
//!   尚未 checkpoint 的内容，与日志模式无关；
//! - 先迁移再切换，快照或迁移失败时库保持原模式，不在半路改文件格式；
//! - 切换只在本进程第一次开这个库（或标记作废、文件被换掉）时尝试；之后开库只读查一次模式，
//!   不会每次都为切换去等排它锁。切不过去（别的连接正占着锁）不阻断开库，这个进程就沿用原模式。
//!
//! WAL 是库文件级属性，旧版本应用的 SQLite（3.7 起）照样能读写，不需要升 `ISSUES_SCHEMA_VERSION`。

use rusqlite::Connection;

const ISSUES_DB_JOURNAL_MODE: &str = "wal";
/// WAL 下 NORMAL 不会损坏库，只可能在断电时丢最后几个事务；非 WAL 下保持默认 FULL。
const ISSUES_DB_SYNCHRONOUS: &str = "NORMAL";

fn is_wal(conn: &Connection) -> bool {
    match conn.pragma_query_value(None, "journal_mode", |row| row.get::<_, String>(0)) {
        Ok(mode) => mode.eq_ignore_ascii_case(ISSUES_DB_JOURNAL_MODE),
        Err(error) => {
            tracing::warn!(%error, "issues.db journal mode query failed");
            false
        }
    }
}

fn set_synchronous(conn: &Connection) {
    if let Err(error) = conn.pragma_update(None, "synchronous", ISSUES_DB_SYNCHRONOUS) {
        tracing::warn!(%error, "issues.db synchronous pragma failed");
    }
}

/// 迁移后调用：不是 WAL 就切过去，切成了再把同步级别降到 NORMAL。失败只记日志。
pub(super) fn switch(conn: &Connection) {
    if !is_wal(conn) {
        let switched =
            conn.pragma_update_and_check(None, "journal_mode", ISSUES_DB_JOURNAL_MODE, |row| {
                row.get::<_, String>(0)
            });
        match switched {
            Ok(mode) if mode.eq_ignore_ascii_case(ISSUES_DB_JOURNAL_MODE) => {}
            Ok(mode) => {
                tracing::warn!(%mode, "issues.db journal mode stayed non-WAL");
                return;
            }
            Err(error) => {
                tracing::warn!(%error, "issues.db journal mode switch failed");
                return;
            }
        }
    }
    set_synchronous(conn);
}

/// 每次开库调用：已是 WAL 就设同步级别；不是就什么都不做（只读查询，不等锁）。
pub(super) fn tune(conn: &Connection) {
    if is_wal(conn) {
        set_synchronous(conn);
    }
}

/// `PRAGMA synchronous` 读回的 NORMAL 数值；只有测试读回校验。
#[cfg(test)]
const SQLITE_SYNCHRONOUS_NORMAL: i64 = 1;

/// 当前连接是否处于 WAL + NORMAL。
#[cfg(test)]
pub(crate) fn is_wal_normal(conn: &Connection) -> bool {
    let sync = conn.pragma_query_value(None, "synchronous", |row| row.get::<_, i64>(0));
    is_wal(conn) && sync.is_ok_and(|value| value == SQLITE_SYNCHRONOUS_NORMAL)
}
