use super::*;
use rusqlite::ffi;
use std::cell::Cell;
use std::path::Path;
use std::sync::mpsc;
use tempfile::tempdir;

const SHORT_TIMEOUT: Duration = Duration::from_millis(20);
const HOLD_LOCK_FOR: Duration = Duration::from_millis(150);
const FAST_RETRY_DELAY: Duration = Duration::from_millis(1);

fn wal_conn(path: &Path, timeout: Duration) -> Connection {
    let conn = Connection::open(path).unwrap();
    conn.busy_timeout(timeout).unwrap();
    conn.pragma_update(None, "journal_mode", "wal").unwrap();
    conn.execute_batch("CREATE TABLE IF NOT EXISTS t (v INTEGER NOT NULL);")
        .unwrap();
    conn
}

fn sqlite_error(code: i32) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(ffi::Error::new(code), None)
}

thread_local! {
    static BUSY_HANDLER_CALLS: Cell<u32> = const { Cell::new(0) };
}

/// 只记录「SQLite 是否想等锁」并拒绝等待：busy handler 在执行语句的线程上同步回调。
fn count_busy_wait(_attempt: i32) -> bool {
    BUSY_HANDLER_CALLS.with(|calls| calls.set(calls.get() + 1));
    false
}

fn count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM t", [], |row| row.get(0))
        .unwrap()
}

/// 另起线程持有写事务 `hold` 时长后提交；返回时锁已被拿住。
fn hold_write_lock(path: &Path, hold: Duration) -> std::thread::JoinHandle<()> {
    let path = path.to_path_buf();
    let (ready_tx, ready_rx) = mpsc::channel();
    let handle = std::thread::spawn(move || {
        let conn = wal_conn(&path, SHORT_TIMEOUT);
        let tx = Transaction::new_unchecked(&conn, TransactionBehavior::Immediate).unwrap();
        tx.execute("INSERT INTO t (v) VALUES (0)", []).unwrap();
        ready_tx.send(()).unwrap();
        std::thread::sleep(hold);
        tx.commit().unwrap();
    });
    ready_rx.recv().unwrap();
    handle
}

#[test]
fn busy_and_locked_codes_are_recognised_including_extended_codes() {
    assert!(is_busy(&sqlite_error(ffi::SQLITE_BUSY)));
    assert!(is_busy(&sqlite_error(ffi::SQLITE_LOCKED)));
    assert!(is_busy(&sqlite_error(ffi::SQLITE_BUSY_SNAPSHOT)));
    assert!(!is_busy(&sqlite_error(ffi::SQLITE_CONSTRAINT)));
    assert!(!is_busy(&rusqlite::Error::QueryReturnedNoRows));
}

#[test]
fn retry_stops_at_the_first_success() {
    let calls = Cell::new(0);
    let result = retry_on_busy_with(BUSY_RETRY_MAX_ATTEMPTS, FAST_RETRY_DELAY, || {
        calls.set(calls.get() + 1);
        if calls.get() < BUSY_RETRY_MAX_ATTEMPTS {
            Err(sqlite_error(ffi::SQLITE_BUSY))
        } else {
            Ok(7)
        }
    });
    assert_eq!(result.unwrap(), 7);
    assert_eq!(calls.get(), BUSY_RETRY_MAX_ATTEMPTS);
}

#[test]
fn retry_gives_up_after_the_bounded_attempts() {
    let calls = Cell::new(0);
    let result: rusqlite::Result<()> =
        retry_on_busy_with(BUSY_RETRY_MAX_ATTEMPTS, FAST_RETRY_DELAY, || {
            calls.set(calls.get() + 1);
            Err(sqlite_error(ffi::SQLITE_LOCKED))
        });
    assert!(is_busy(&result.unwrap_err()));
    assert_eq!(calls.get(), BUSY_RETRY_MAX_ATTEMPTS);
}

#[test]
fn non_busy_errors_are_not_retried() {
    let calls = Cell::new(0);
    let result: rusqlite::Result<()> =
        retry_on_busy_with(BUSY_RETRY_MAX_ATTEMPTS, FAST_RETRY_DELAY, || {
            calls.set(calls.get() + 1);
            Err(sqlite_error(ffi::SQLITE_CONSTRAINT))
        });
    assert!(!is_busy(&result.unwrap_err()));
    assert_eq!(calls.get(), 1);
}

/// 回归：连接 A 开延迟事务先读，B 写入并提交，A 再写 → WAL 立即返回 BUSY_SNAPSHOT，
/// 不走 busy_timeout（调大超时无效）。改用 IMMEDIATE 后同一段"读后写"成功。
#[test]
fn deferred_read_then_write_hits_busy_snapshot_but_immediate_succeeds() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("snapshot.db");
    let a = wal_conn(&path, SQLITE_BUSY_TIMEOUT);
    let b = wal_conn(&path, SQLITE_BUSY_TIMEOUT);

    let deferred = Transaction::new_unchecked(&a, TransactionBehavior::Deferred).unwrap();
    assert_eq!(count(&deferred), 0);
    b.execute("INSERT INTO t (v) VALUES (1)", []).unwrap();
    // 用计数 handler 替换 busy_timeout：直接证明 SQLite 没有进入等锁，而不是量墙钟。
    a.busy_handler(Some(count_busy_wait)).unwrap();
    let waits_before = BUSY_HANDLER_CALLS.with(Cell::get);
    let error = deferred
        .execute("INSERT INTO t (v) VALUES (2)", [])
        .unwrap_err();
    assert!(is_busy(&error), "expected BUSY_SNAPSHOT, got {error}");
    assert_eq!(
        error.sqlite_error().map(|e| e.extended_code),
        Some(ffi::SQLITE_BUSY_SNAPSHOT)
    );
    assert_eq!(
        BUSY_HANDLER_CALLS.with(Cell::get) - waits_before,
        0,
        "snapshot busy must not wait"
    );
    drop(deferred);
    a.busy_timeout(SQLITE_BUSY_TIMEOUT).unwrap();

    b.execute("INSERT INTO t (v) VALUES (3)", []).unwrap();
    let total = with_immediate(&a, |tx| {
        let seen = count(tx);
        tx.execute("INSERT INTO t (v) VALUES (?1)", [seen])?;
        Ok(seen + 1)
    })
    .unwrap();
    assert_eq!(total, 3);
    assert_eq!(count(&b), 3);
}

/// 另一连接持有写事务时，IMMEDIATE 写事务在 busy_timeout 内等到锁释放后成功。
#[test]
fn immediate_write_waits_for_a_held_write_lock() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("wait.db");
    let conn = wal_conn(&path, SQLITE_BUSY_TIMEOUT);
    let holder = hold_write_lock(&path, HOLD_LOCK_FOR);
    with_immediate(&conn, |tx| {
        tx.execute("INSERT INTO t (v) VALUES (1)", []).map(|_| ())
    })
    .unwrap();
    holder.join().unwrap();
    assert_eq!(count(&conn), 2);
}

/// busy_timeout 等不满锁释放时，有限次退避重试兜底成功。
#[test]
fn retry_recovers_once_the_held_lock_is_released() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("retry.db");
    let conn = wal_conn(&path, SHORT_TIMEOUT);
    let holder = hold_write_lock(&path, HOLD_LOCK_FOR);
    let attempts = Cell::new(0);
    retry_on_busy_with(BUSY_RETRY_MAX_ATTEMPTS, HOLD_LOCK_FOR, || {
        attempts.set(attempts.get() + 1);
        with_immediate(&conn, |tx| {
            tx.execute("INSERT INTO t (v) VALUES (1)", []).map(|_| ())
        })
    })
    .unwrap();
    holder.join().unwrap();
    assert!(
        attempts.get() > 1,
        "first attempt should have hit the held lock"
    );
    assert_eq!(count(&conn), 2);
}

/// 固定 SQLite 行为：延迟事务的**第一条语句就是写**（没有先读）时，事务还没拿读快照，
/// 写锁被别的连接持有会走 busy_timeout 等待；对方提交后从最新快照开始，成功且能看到对方的写入，
/// 不会返回 BUSY_SNAPSHOT。所以"只写不读"的事务保持 Deferred 也安全，不必改 IMMEDIATE。
#[test]
fn deferred_write_first_waits_for_writer_instead_of_busy_snapshot() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("write_first.db");
    let a = wal_conn(&path, SQLITE_BUSY_TIMEOUT);
    let holder = hold_write_lock(&path, HOLD_LOCK_FOR);
    let deferred = Transaction::new_unchecked(&a, TransactionBehavior::Deferred).unwrap();
    let changed = deferred
        .execute("UPDATE t SET v = v + 1", [])
        .expect("write-first deferred statement must wait, not fail with BUSY_SNAPSHOT");
    deferred.commit().unwrap();
    holder.join().unwrap();
    // 等到了 B 提交的那一行并在其上更新：A 的快照晚于 B 的提交。
    assert_eq!(changed, 1);
    let total: i64 = a
        .query_row("SELECT SUM(v) FROM t", [], |row| row.get(0))
        .unwrap();
    assert_eq!(total, 1);
}

/// 领域错误版：事务体返回的业务错误回滚并原样返回，不重试。
#[test]
fn immediate_as_returns_domain_error_without_retry_and_rolls_back() {
    let dir = tempdir().unwrap();
    let conn = wal_conn(&dir.path().join("domain.db"), SQLITE_BUSY_TIMEOUT);
    let calls = Cell::new(0);
    let result: Result<(), String> = immediate_with_retry_as(
        &conn,
        |tx| {
            calls.set(calls.get() + 1);
            tx.execute("INSERT INTO t (v) VALUES (1)", [])
                .map_err(|e| e.to_string())?;
            Err("quota".to_owned())
        },
        |e| e.to_string(),
    );
    assert_eq!(result.unwrap_err(), "quota");
    assert_eq!(calls.get(), 1);
    assert_eq!(count(&conn), 0);
}

/// 领域错误版：等满 busy_timeout 仍拿不到写锁时整体重做，锁释放后成功提交。
#[test]
fn immediate_as_retries_when_begin_hits_busy() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("domain_retry.db");
    let conn = wal_conn(&path, SHORT_TIMEOUT);
    let holder = hold_write_lock(&path, HOLD_LOCK_FOR);
    let value: Result<i64, String> = immediate_with_retry_as(
        &conn,
        |tx| {
            tx.execute("INSERT INTO t (v) VALUES (1)", [])
                .map_err(|e| e.to_string())?;
            Ok(count(tx))
        },
        |e| e.to_string(),
    );
    holder.join().unwrap();
    assert_eq!(value.unwrap(), 2);
}

#[test]
fn failed_immediate_body_rolls_back() {
    let dir = tempdir().unwrap();
    let conn = wal_conn(&dir.path().join("rollback.db"), SQLITE_BUSY_TIMEOUT);
    let result: rusqlite::Result<()> = with_immediate(&conn, |tx| {
        tx.execute("INSERT INTO t (v) VALUES (1)", [])?;
        Err(sqlite_error(ffi::SQLITE_CONSTRAINT))
    });
    assert!(result.is_err());
    assert_eq!(count(&conn), 0);
}

#[test]
fn busy_timeout_policy_lock_values() {
    assert!(SQLITE_BUSY_TIMEOUT >= Duration::from_secs(5));
    assert!(SQLITE_BUSY_TIMEOUT < Duration::from_secs(15));
    assert_eq!(BUSY_RETRY_MAX_ATTEMPTS, 3);
}
