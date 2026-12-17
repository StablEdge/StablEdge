//! 除 `public_entry_points_keep_caller_error_semantics` 外都用各自的 [`Pool`]：全局池被并行的
//! 其他测试共用，开库次数、空闲条数断言在那上面不稳定。临时目录先于池声明，池先 drop、连接先关，
//! Windows 上临时目录才删得掉。

use super::*;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Barrier;
use tempfile::tempdir;

/// 显式打开复用：不随 `USER_DB_POOL_ENABLED` 的取值变化。
fn pooled() -> PoolConfig {
    PoolConfig {
        enabled: true,
        max_idle: USER_DB_POOL_MAX_IDLE,
        max_roots: USER_DB_POOL_MAX_ROOTS,
        idle_ttl: USER_DB_POOL_IDLE_TTL,
    }
}

fn opens(user_root: &Path) -> usize {
    OPENS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .filter(|path| path.as_path() == user_root)
        .count()
}

fn idle_count(pool: &Pool, user_root: &Path) -> usize {
    pool.lock()
        .get(&user_root.join(USER_DB_FILE))
        .map_or(0, |entry| entry.idle.len())
}

fn tracked(pool: &Pool, user_root: &Path) -> bool {
    pool.lock().contains_key(&user_root.join(USER_DB_FILE))
}

fn select_one(conn: &mut Connection) -> rusqlite::Result<i64> {
    conn.query_row("SELECT 1", [], |row| row.get(0))
}

fn borrow_with(pool: &Pool, config: &PoolConfig, user_root: &Path) {
    run(pool, config, user_root, select_one, std::convert::identity).unwrap();
}

fn borrow(pool: &Pool, user_root: &Path) {
    borrow_with(pool, &pooled(), user_root);
}

#[test]
fn second_borrow_reuses_the_first_connection() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    borrow(&pool, dir.path());
    borrow(&pool, dir.path());
    assert_eq!(opens(dir.path()), 1);
    assert_eq!(idle_count(&pool, dir.path()), 1);
}

/// 走全局池：只断言结果与错误映射，不断言开库次数。
#[test]
fn public_entry_points_keep_caller_error_semantics() {
    let dir = tempdir().unwrap();
    assert_eq!(with_user_db(dir.path(), select_one).unwrap(), 1);
    let text: Result<i64, String> = with_user_db_as(
        dir.path(),
        |conn| select_one(conn).map_err(|e| e.to_string()),
        |e| e.to_string(),
    );
    assert_eq!(text, Ok(1));

    let broken = tempdir().unwrap();
    // user.db 是同名目录时开库必然失败。
    std::fs::create_dir(broken.path().join(USER_DB_FILE)).unwrap();
    assert!(with_user_db(broken.path(), select_one).is_err());
    let mapped: Result<i64, String> = with_user_db_as(
        broken.path(),
        |conn| select_one(conn).map_err(|e| e.to_string()),
        |_| "open failed".to_owned(),
    );
    assert_eq!(mapped, Err("open failed".to_owned()));
    evict(dir.path());
    evict(broken.path());
}

#[test]
fn open_transaction_is_not_returned() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    run(
        &pool,
        &pooled(),
        dir.path(),
        |conn| conn.execute_batch("BEGIN IMMEDIATE"),
        std::convert::identity,
    )
    .unwrap();
    assert_eq!(idle_count(&pool, dir.path()), 0);
    borrow(&pool, dir.path());
    assert_eq!(opens(dir.path()), 2);
}

#[test]
fn error_result_is_not_returned() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    let result: rusqlite::Result<()> = run(
        &pool,
        &pooled(),
        dir.path(),
        |_| Err(rusqlite::Error::InvalidQuery),
        std::convert::identity,
    );
    assert!(result.is_err());
    assert_eq!(idle_count(&pool, dir.path()), 0);
}

#[test]
fn panic_drops_the_connection() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        run(
            &pool,
            &pooled(),
            dir.path(),
            |_| -> rusqlite::Result<()> { panic!("borrower panicked") },
            std::convert::identity,
        )
    }));
    assert!(outcome.is_err());
    assert_eq!(idle_count(&pool, dir.path()), 0);
}

#[test]
fn evict_during_borrow_drops_the_connection_on_return() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    borrow(&pool, dir.path());
    run(
        &pool,
        &pooled(),
        dir.path(),
        |conn| {
            std::thread::scope(|scope| scope.spawn(|| pool.evict(dir.path())).join().unwrap());
            select_one(conn)
        },
        std::convert::identity,
    )
    .unwrap();
    assert_eq!(idle_count(&pool, dir.path()), 0);
}

#[test]
fn stale_return_is_rejected_after_entry_is_rebuilt() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    run(
        &pool,
        &pooled(),
        dir.path(),
        |conn| {
            pool.evict(dir.path());
            // 另一个借用者在 evict 之后重建了条目并放回一条新连接。
            std::thread::scope(|scope| scope.spawn(|| borrow(&pool, dir.path())).join().unwrap());
            select_one(conn)
        },
        std::convert::identity,
    )
    .unwrap();
    assert_eq!(opens(dir.path()), 2);
    assert_eq!(idle_count(&pool, dir.path()), 1);
}

#[test]
fn evict_on_parent_directory_covers_nested_user_roots() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    let user_root = dir.path().join("tenants").join("t").join("users").join("u");
    std::fs::create_dir_all(&user_root).unwrap();
    borrow(&pool, &user_root);
    assert_eq!(idle_count(&pool, &user_root), 1);
    pool.evict(dir.path());
    assert!(!tracked(&pool, &user_root));
}

#[test]
fn empty_path_evicts_nothing() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    borrow(&pool, dir.path());
    pool.evict(Path::new(""));
    assert_eq!(idle_count(&pool, dir.path()), 1);
}

#[test]
fn evict_releases_user_db_for_rename() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    borrow(&pool, dir.path());
    let db = dir.path().join(USER_DB_FILE);
    let moved = dir.path().join(format!("{USER_DB_FILE}.moved"));
    // SQLite 在 Windows 上开文件不带 FILE_SHARE_DELETE：池里还留着连接时改名必然失败。
    #[cfg(windows)]
    assert!(std::fs::rename(&db, &moved).is_err());
    pool.evict(dir.path());
    std::fs::rename(&db, &moved).unwrap();
    assert!(moved.is_file());
}

#[test]
fn idle_connection_expires_after_ttl() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    let expiring = PoolConfig {
        idle_ttl: Duration::ZERO,
        ..pooled()
    };
    borrow_with(&pool, &expiring, dir.path());
    assert_eq!(idle_count(&pool, dir.path()), 1);
    borrow_with(&pool, &expiring, dir.path());
    assert_eq!(opens(dir.path()), 2);
    assert_eq!(idle_count(&pool, dir.path()), 1);
}

#[test]
fn checkout_sweeps_expired_connections_of_other_roots() {
    let (left, right) = (tempdir().unwrap(), tempdir().unwrap());
    let pool = Pool::default();
    let expiring = PoolConfig {
        idle_ttl: Duration::ZERO,
        ..pooled()
    };
    borrow_with(&pool, &expiring, left.path());
    borrow_with(&pool, &expiring, right.path());
    assert_eq!(idle_count(&pool, left.path()), 0);
    assert_eq!(idle_count(&pool, right.path()), 1);
}

#[test]
fn least_recently_borrowed_root_is_dropped_beyond_max_roots() {
    let roots = [tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap()];
    let pool = Pool::default();
    let capped = PoolConfig {
        max_roots: roots.len() - 1,
        ..pooled()
    };
    for root in &roots {
        borrow_with(&pool, &capped, root.path());
    }
    assert!(!tracked(&pool, roots[0].path()));
    assert_eq!(idle_count(&pool, roots[1].path()), 1);
    assert_eq!(idle_count(&pool, roots[2].path()), 1);
}

#[test]
fn take_expired_splits_by_age() {
    let ttl = USER_DB_POOL_IDLE_TTL;
    let base = Instant::now();
    let idle_at = |returned_at| Idle {
        conn: Connection::open_in_memory().unwrap(),
        returned_at,
    };
    let mut idle = vec![idle_at(base), idle_at(base + ttl / 2)];
    let expired = take_expired(&mut idle, base + ttl, ttl);
    assert_eq!(expired.len(), 1);
    assert_eq!(idle.len(), 1);
    assert_eq!(idle[0].returned_at, base + ttl / 2);
}

#[test]
fn concurrent_borrows_stay_within_bounds() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    // 先把库建好、迁移跑完，并发阶段只比开库次数。
    drop(open_user_db(dir.path()).unwrap());
    let config = pooled();
    let threads = config.max_idle * 2;
    let barrier = Barrier::new(threads);
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                run(
                    &pool,
                    &config,
                    dir.path(),
                    |conn| {
                        barrier.wait();
                        select_one(conn)
                    },
                    std::convert::identity,
                )
                .unwrap();
            });
        }
    });
    assert!(opens(dir.path()) <= threads);
    assert!(idle_count(&pool, dir.path()) <= config.max_idle);
}

#[test]
fn nested_borrow_uses_a_second_connection() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    run(
        &pool,
        &pooled(),
        dir.path(),
        |outer| {
            borrow(&pool, dir.path());
            select_one(outer)
        },
        std::convert::identity,
    )
    .unwrap();
    assert_eq!(opens(dir.path()), 2);
    assert_eq!(idle_count(&pool, dir.path()), 2);
}

#[test]
fn disabled_pool_opens_every_time() {
    let dir = tempdir().unwrap();
    let pool = Pool::default();
    let disabled = PoolConfig {
        enabled: false,
        ..pooled()
    };
    borrow_with(&pool, &disabled, dir.path());
    borrow_with(&pool, &disabled, dir.path());
    assert_eq!(opens(dir.path()), 2);
    assert_eq!(idle_count(&pool, dir.path()), 0);
}
