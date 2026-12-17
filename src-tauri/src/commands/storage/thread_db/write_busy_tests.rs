//! 写锁争用回归：另一连接持有写事务时，撤回边界写入（`thread_update` 的
//! `cache_boundary_pending`）与正文保存在锁释放后成功；等满 busy_timeout 的那次由退避重试兜底。
use super::*;
use crate::storage::db::busy::{backoffs_on_this_thread, SQLITE_BUSY_TIMEOUT};
use crate::storage::db::open_user_db;
use std::path::Path;
use std::time::Duration;
use tempfile::tempdir;

/// 持锁时长：远小于 busy_timeout（验证"等待"路径），又大于下面的短 busy_timeout（验证"重试"路径）。
const HOLD_LOCK_FOR: Duration = Duration::from_millis(150);
/// 故意调短的 busy_timeout，让首次尝试等不到锁、必须靠 `retry_on_busy` 退避重做。
const SHORT_BUSY_TIMEOUT: Duration = Duration::from_millis(20);
const PENDING: &str = r#"{"reason":"withdraw","baseCacheEpoch":2}"#;

fn seed(root: &Path) {
    let conn = open_user_db(root).unwrap();
    save_messages(&conn, "t", "[]", 0).unwrap();
}

/// 起一个线程用独立连接持有写锁 `HOLD_LOCK_FOR`，返回时锁已拿到。
fn hold_write_lock(root: &Path) -> std::thread::JoinHandle<()> {
    let root = root.to_path_buf();
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let holder = std::thread::spawn(move || {
        let conn = open_user_db(&root).unwrap();
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        locked_tx.send(()).unwrap();
        std::thread::sleep(HOLD_LOCK_FOR);
        conn.execute_batch("COMMIT").unwrap();
    });
    locked_rx.recv().unwrap();
    holder
}

fn boundary_patch() -> ThreadUpdatePatch {
    ThreadUpdatePatch {
        cache_boundary_pending: Some(PENDING.into()),
        ..ThreadUpdatePatch::default()
    }
}

#[test]
fn withdraw_boundary_write_waits_for_concurrent_writer() {
    let dir = tempdir().unwrap();
    seed(dir.path());
    let conn = open_user_db(dir.path()).unwrap();
    let holder = hold_write_lock(dir.path());
    update_thread_retrying(&conn, "t", boundary_patch()).unwrap();
    holder.join().unwrap();
    let stored = get_thread(&conn, "t").unwrap().unwrap();
    assert_eq!(stored.cache_boundary_pending.as_deref(), Some(PENDING));
}

#[test]
fn withdraw_boundary_write_retries_after_busy_timeout_expires() {
    let dir = tempdir().unwrap();
    seed(dir.path());
    let conn = open_user_db(dir.path()).unwrap();
    conn.busy_timeout(SHORT_BUSY_TIMEOUT).unwrap();
    let holder = hold_write_lock(dir.path());
    update_thread_retrying(&conn, "t", boundary_patch()).unwrap();
    holder.join().unwrap();
    conn.busy_timeout(SQLITE_BUSY_TIMEOUT).unwrap();
    let stored = get_thread(&conn, "t").unwrap().unwrap();
    assert_eq!(stored.cache_boundary_pending.as_deref(), Some(PENDING));
}

#[test]
fn message_save_retries_after_busy_timeout_expires() {
    let dir = tempdir().unwrap();
    seed(dir.path());
    let conn = open_user_db(dir.path()).unwrap();
    let base = thread_content::revision(&conn, "t").unwrap();
    conn.busy_timeout(SHORT_BUSY_TIMEOUT).unwrap();
    let holder = hold_write_lock(dir.path());
    let saved = save_messages_retrying(&conn, "t", "[]", 0, Some(base)).unwrap();
    holder.join().unwrap();
    assert!(saved.is_some_and(|revision| revision > base));
}

/// revision 冲突不是锁争用：直接返回 `None`，不重试、不写入。
#[test]
fn revision_conflict_is_not_retried() {
    let dir = tempdir().unwrap();
    seed(dir.path());
    let conn = open_user_db(dir.path()).unwrap();
    let base = thread_content::revision(&conn, "t").unwrap();
    let stale = base - 1;
    assert_eq!(
        save_messages_retrying(&conn, "t", "[]", 0, Some(stale)).unwrap(),
        None
    );
    assert_eq!(thread_content::revision(&conn, "t").unwrap(), base);
}

/// 非 busy 的 SQL 错误（这里是只读连接写入）原样上抛，不进入退避。
#[test]
fn non_busy_error_is_returned_without_retry() {
    let dir = tempdir().unwrap();
    seed(dir.path());
    let _writer = open_user_db(dir.path()).unwrap();
    let readonly = Connection::open_with_flags(
        dir.path().join(crate::storage::db::constants::USER_DB_FILE),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    let backoffs_before = backoffs_on_this_thread();
    let error = update_thread_retrying(&readonly, "t", boundary_patch()).unwrap_err();
    assert!(!crate::storage::db::busy::is_busy(&error));
    assert_eq!(
        backoffs_on_this_thread() - backoffs_before,
        0,
        "non-busy errors must not back off"
    );
}
