//! `issues.db` 开库迁移的进程内去重：每个进程、每个库路径只迁移一次（Q-49）。
//!
//! 以前每次 [`super::store::open`] 都进 `migrate`，库已是最新也要先 `BEGIN IMMEDIATE` 抢写锁；
//! exec gate、每次工具调用、每条 shell 命令的只读检查并发时排队等满 busy_timeout 后报 locked。
//! 这里照 `storage::db::schema_verified` 的做法，按库路径记住本进程迁移（含末档的兜底补列）
//! 完成时的 SQLite `PRAGMA schema_version`。之后开库只做两次只读查询，都对得上就跳过 `migrate`：
//!
//! - `app_meta` 里的版本号必须等于当前版本：文件被换成旧库时不看 cookie，照常迁移（含升级快照）；
//! - schema cookie 必须等于记下的值：建表、删表、改列都会让它递增，换文件时通常也会变；
//! - 数据找回整文件替换 `issues.db` 后显式调 [`forget`]，不赌 cookie 恰好变了。
//!
//! 首次或失效时按库路径持进程内迁移锁，锁内再查一次，并发首开只有一个线程真正迁移。
//! 跨进程仍由 `migrate` 的 IMMEDIATE 事务 + busy_timeout 串行化。任何查询出错都原样上抛，
//! 由开库调用方按拒绝处理，不会因为查不了就当成「已校验」放行。

use super::constants::{ISSUES_DB_FILE, ISSUES_SCHEMA_VERSION};
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

fn verified() -> &'static Mutex<HashMap<PathBuf, i64>> {
    static VERIFIED: OnceLock<Mutex<HashMap<PathBuf, i64>>> = OnceLock::new();
    VERIFIED.get_or_init(|| Mutex::new(HashMap::new()))
}

fn locks() -> &'static Mutex<HashMap<PathBuf, Arc<Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn schema_cookie(conn: &Connection) -> Result<i64, String> {
    conn.pragma_query_value(None, "schema_version", |row| row.get(0))
        .map_err(|e| format!("读取任务库结构版本失败：{e}"))
}

/// 该路径在本进程已迁移到当前版本，且库结构此后没变过。没记过时不查库。
pub(super) fn is_current(conn: &Connection, db_path: &Path) -> Result<bool, String> {
    let marked = verified()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(db_path)
        .copied();
    let Some(marked) = marked else {
        return Ok(false);
    };
    if super::migrations::schema_version(conn)? != ISSUES_SCHEMA_VERSION {
        return Ok(false);
    }
    Ok(schema_cookie(conn)? == marked)
}

/// 迁移成功后记下当前 cookie。
pub(super) fn mark(conn: &Connection, db_path: &Path) -> Result<(), String> {
    let cookie = schema_cookie(conn)?;
    verified()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(db_path.to_path_buf(), cookie);
    Ok(())
}

/// 该用户库下次开库必须重新迁移、校验：数据找回整文件替换 `issues.db` 后调用。
pub fn forget(user_root: &Path) {
    verified()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(&user_root.join(ISSUES_DB_FILE));
}

/// 同一库路径的迁移锁（不同用户、不同临时库互不排队）。
pub(super) fn migration_lock(db_path: &Path) -> Arc<Mutex<()>> {
    let mut locks = locks().lock().unwrap_or_else(PoisonError::into_inner);
    Arc::clone(locks.entry(db_path.to_path_buf()).or_default())
}

/// 测试观测点：真正进了 `migrate`（即执行了 `BEGIN IMMEDIATE`）的库路径，每进一次记一条。
#[cfg(test)]
static MIGRATE_RUNS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

#[cfg(test)]
pub(super) fn record_run(db_path: &Path) {
    MIGRATE_RUNS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .push(db_path.to_path_buf());
}

/// 该用户库在本进程进 `migrate` 的次数。
#[cfg(test)]
pub(crate) fn migrate_runs(user_root: &Path) -> usize {
    let db_path = user_root.join(ISSUES_DB_FILE);
    MIGRATE_RUNS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .filter(|path| **path == db_path)
        .count()
}
