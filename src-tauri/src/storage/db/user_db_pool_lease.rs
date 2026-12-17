//! 池连接的两种借法（Q-286 扩大连接池覆盖面时加）：
//! - [`checkout`]：调用方自己持有连接，可以跨 `await`、跨线程移动（先在 blocking 线程开库、拿到
//!   对话写锁后再写）。约定和 [`super::with_user_db`] 相同：只有成功路径上 [`PooledUserDb::run`] 的
//!   闭包返回 Ok，或显式 [`PooledUserDb::release`]，连接才回池；中途出错、提前返回或 panic 时它随值
//!   drop，直接关闭。
//! - [`with_optional_user_db`]：开不了库时按「没有 user.db」处理的调用方（任务门控的父对话查找）。
//!
//! 两种都只借不改连接级状态，归还时照旧要求连接回到自动提交、代次没变，否则关掉。

use super::{open_counted, Lease, Pool, PoolConfig, CONFIG, POOL};
use crate::storage::db::constants::USER_DB_FILE;
use rusqlite::Connection;
use std::path::Path;

/// 借一条连接交给调用方持有。
#[track_caller]
pub fn checkout(user_root: &Path) -> rusqlite::Result<PooledUserDb> {
    checkout_in(&POOL, &CONFIG, user_root)
}

/// 借一条连接给 `f`；开库失败时 `f` 拿到 `None`。`f` 跑完连接总是尝试放回（不看 `f` 的结果）：
/// 只用于不会在连接上留下半截状态的调用方，未结束的事务仍会让归还改为关闭。
#[track_caller]
pub fn with_optional_user_db<T>(user_root: &Path, f: impl FnOnce(Option<&Connection>) -> T) -> T {
    match checkout(user_root) {
        Ok(conn) => {
            let result = f(Some(&conn));
            conn.release();
            result
        }
        Err(_) => f(None),
    }
}

#[track_caller]
fn checkout_in(
    pool: &Pool,
    config: &PoolConfig,
    user_root: &Path,
) -> rusqlite::Result<PooledUserDb> {
    let lease = if config.enabled {
        Lease::checkout(pool, config, user_root)?
    } else {
        // 代次 0 不会和任何条目相等（发号器从 1 起），归还时一定关掉。
        Lease {
            key: user_root.join(USER_DB_FILE),
            generation: 0,
            conn: open_counted(user_root)?,
        }
    };
    Ok(PooledUserDb { lease })
}

/// [`checkout`] 借出的连接；解引用就是 [`Connection`]。
pub struct PooledUserDb {
    lease: Lease,
}

impl PooledUserDb {
    /// 成功路径上放回池（仍要求回到自动提交、代次没变，否则关掉）。
    pub fn release(self) {
        self.lease.release(&POOL, &CONFIG);
    }

    /// 用这条连接跑 `f`，返回 Ok 才放回池，出错就关掉。
    pub fn run<T, E>(mut self, f: impl FnOnce(&mut Connection) -> Result<T, E>) -> Result<T, E> {
        let result = f(&mut self.lease.conn);
        if result.is_ok() {
            self.release();
        }
        result
    }

    #[cfg(test)]
    fn release_to(self, pool: &Pool, config: &PoolConfig) {
        self.lease.release(pool, config);
    }
}

impl std::ops::Deref for PooledUserDb {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.lease.conn
    }
}

impl std::ops::DerefMut for PooledUserDb {
    fn deref_mut(&mut self) -> &mut Connection {
        &mut self.lease.conn
    }
}

#[cfg(test)]
mod tests {
    use super::super::OPENS;
    use super::*;
    use crate::storage::db::constants::{
        USER_DB_POOL_IDLE_TTL, USER_DB_POOL_MAX_IDLE, USER_DB_POOL_MAX_ROOTS,
    };
    use std::sync::PoisonError;
    use tempfile::tempdir;

    fn config(enabled: bool) -> PoolConfig {
        PoolConfig {
            enabled,
            max_idle: USER_DB_POOL_MAX_IDLE,
            max_roots: USER_DB_POOL_MAX_ROOTS,
            idle_ttl: USER_DB_POOL_IDLE_TTL,
        }
    }

    fn idle_count(pool: &Pool, user_root: &Path) -> usize {
        pool.lock()
            .get(&user_root.join(USER_DB_FILE))
            .map_or(0, |entry| entry.idle.len())
    }

    fn opens(user_root: &Path) -> usize {
        let opened = OPENS.lock().unwrap_or_else(PoisonError::into_inner);
        opened.iter().filter(|path| *path == user_root).count()
    }

    fn select_one(conn: &Connection) -> rusqlite::Result<i64> {
        conn.query_row("SELECT 1", [], |row| row.get(0))
    }

    #[test]
    fn lease_returns_only_when_released() {
        let dir = tempdir().unwrap();
        let pool = Pool::default();
        let lease = checkout_in(&pool, &config(true), dir.path()).unwrap();
        assert_eq!(select_one(&lease).unwrap(), 1);
        lease.release_to(&pool, &config(true));
        assert_eq!(idle_count(&pool, dir.path()), 1);

        // 没 release（错误路径提前返回）就随值关掉。
        let dropped = checkout_in(&pool, &config(true), dir.path()).unwrap();
        assert_eq!(idle_count(&pool, dir.path()), 0);
        drop(dropped);
        assert_eq!(idle_count(&pool, dir.path()), 0);
        assert_eq!(opens(dir.path()), 1);
    }

    #[test]
    fn lease_with_open_transaction_is_not_returned() {
        let dir = tempdir().unwrap();
        let pool = Pool::default();
        let lease = checkout_in(&pool, &config(true), dir.path()).unwrap();
        lease.execute_batch("BEGIN").unwrap();
        lease.release_to(&pool, &config(true));
        assert_eq!(idle_count(&pool, dir.path()), 0);
    }

    #[test]
    fn lease_from_disabled_pool_is_never_kept() {
        let dir = tempdir().unwrap();
        let pool = Pool::default();
        let kept = checkout_in(&pool, &config(true), dir.path()).unwrap();
        kept.release_to(&pool, &config(true));
        let lease = checkout_in(&pool, &config(false), dir.path()).unwrap();
        lease.release_to(&pool, &config(true));
        assert_eq!(idle_count(&pool, dir.path()), 1, "只留池里原有的那一条");
        assert_eq!(opens(dir.path()), 2);
    }

    /// 走全局池：只断言结果，不断言开库次数。
    #[test]
    fn run_and_optional_borrow_keep_results() {
        let dir = tempdir().unwrap();
        let lease = checkout(dir.path()).unwrap();
        assert_eq!(lease.run(|conn| select_one(conn)).unwrap(), 1);
        let failed: Result<i64, &str> = checkout(dir.path()).unwrap().run(|_| Err("boom"));
        assert_eq!(failed, Err("boom"));
        let borrowed =
            with_optional_user_db(dir.path(), |conn| conn.map(|c| select_one(c).unwrap()));
        assert_eq!(borrowed, Some(1));

        let broken = tempdir().unwrap();
        // user.db 是同名目录时开库必然失败。
        std::fs::create_dir(broken.path().join(USER_DB_FILE)).unwrap();
        assert!(with_optional_user_db(broken.path(), |conn| conn.is_none()));
    }
}
