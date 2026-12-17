//! 任务的持久化：每用户一份独立的 `issues.db`，不进 `user.db`。库按 `user_root` 分开，
//! 切换账号后彼此看不见。
//!
//! 独立成库与 `team.db` 同理：旧版应用不认识这个文件，原样留着，不会因为它拒绝打开 `user.db`。
//! 已有库（版本 > 0）低于当前版本时，迁移前先用 `storage::db::upgrade_backup` 打一份快照，
//! 与 `user.db` 共用 `upgrade_backups/` 目录、清单和保留策略；快照失败就不迁移。
//!
//! 每个进程对每个库路径只迁移一次（`store_verified`）：之后开库只做只读检查，不再抢写锁。
//! 库跑在 WAL 下（`store_wal`），运行中伴随 `issues.db-wal` / `issues.db-shm`：替换、删除库文件时要连带处理。

use super::constants::{ISSUES_DB_FILE, ISSUES_SCHEMA_VERSION};
use super::{store_verified, store_wal};
use crate::storage::db::upgrade_backup;
use rusqlite::Connection;
use std::path::Path;

pub use super::migrations::migrate;
pub use super::store_verified::forget as forget_verified;
#[cfg(test)]
pub(crate) use super::store_verified::migrate_runs;

pub fn open(user_root: &Path) -> Result<Connection, String> {
    let db_path = user_root.join(ISSUES_DB_FILE);
    let mut conn = Connection::open(&db_path).map_err(|e| format!("打开任务库失败：{e}"))?;
    conn.busy_timeout(crate::storage::db::busy::SQLITE_BUSY_TIMEOUT)
        .map_err(|e| format!("设置任务库等待失败：{e}"))?;
    conn.pragma_update(None, "foreign_keys", true)
        .map_err(|e| format!("开启任务库外键失败：{e}"))?;
    let backup_dir = user_root.join(upgrade_backup::UPGRADE_BACKUPS_DIR);
    if !store_verified::is_current(&conn, &db_path)? {
        migrate_once(&mut conn, &db_path, &backup_dir)?;
    }
    store_wal::tune(&conn);
    upgrade_backup::record_launch(&backup_dir);
    Ok(conn)
}

/// 首次打开或校验失效：持该库的进程内迁移锁，锁内再查一次（并发首开的后来者直接返回），
/// 再按原顺序做升级快照、迁移（含末档兜底补列）；迁移成功后切 WAL，最后记下 schema cookie。
fn migrate_once(conn: &mut Connection, db_path: &Path, backup_dir: &Path) -> Result<(), String> {
    let lock = store_verified::migration_lock(db_path);
    let _serialized = lock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if store_verified::is_current(conn, db_path)? {
        return Ok(());
    }
    #[cfg(test)]
    store_verified::record_run(db_path);
    snapshot_before_upgrade(conn, backup_dir)?;
    migrate(conn)?;
    store_wal::switch(conn);
    store_verified::mark(conn, db_path)
}

/// 全新库（版本 0）没有可备份的内容；已是当前版本或比本程序新时不打快照。
fn snapshot_before_upgrade(conn: &Connection, backup_dir: &Path) -> Result<(), String> {
    let current = super::migrations::schema_version(conn)?;
    if current == 0 || current >= ISSUES_SCHEMA_VERSION {
        return Ok(());
    }
    upgrade_backup::snapshot(
        conn,
        backup_dir,
        ISSUES_DB_FILE,
        current,
        ISSUES_SCHEMA_VERSION,
    )
    .map(|_| ())
    .map_err(|error| {
        tracing::error!(%error, from_version = current, "issues.db pre-upgrade snapshot failed");
        format!("任务库升级前快照失败，未迁移：{error}")
    })
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// 库里的枚举列不认识时按 SQLite 转换错误上抛，不悄悄换成默认值。
pub fn parse_enum<T>(
    raw: &str,
    column: usize,
    parse: fn(&str) -> Option<T>,
) -> rusqlite::Result<T> {
    parse(raw).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            format!("未知取值 {raw}").into(),
        )
    })
}

/// 可空枚举列。
pub fn parse_opt_enum<T>(
    raw: Option<String>,
    column: usize,
    parse: fn(&str) -> Option<T>,
) -> rusqlite::Result<Option<T>> {
    raw.map(|value| parse_enum(&value, column, parse))
        .transpose()
}
