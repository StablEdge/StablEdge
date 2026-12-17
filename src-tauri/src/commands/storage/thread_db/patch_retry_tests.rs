//! 增量保存的写锁争用回归：另一连接持锁时退避后成功；业务结果（冲突 / 拒绝）不重试。
use super::*;
use crate::storage::db::busy::{backoffs_on_this_thread, SQLITE_BUSY_TIMEOUT};
use crate::storage::db::open_user_db;
use crate::storage::db::thread_content::{self, PatchRefusal};
use std::path::Path;
use std::time::Duration;
use tempfile::tempdir;

/// 持锁时长：大于下面的短 busy_timeout，首次尝试必然等不到锁。
const HOLD_LOCK_FOR: Duration = Duration::from_millis(150);
/// 故意调短的 busy_timeout，让首次尝试失败、必须靠 `retry_on_busy` 退避重做。
const SHORT_BUSY_TIMEOUT: Duration = Duration::from_millis(20);

fn seg(id: &str, seq: i64, content: &str) -> Value {
    serde_json::json!({
        "id": id, "seqNo": seq, "createdAt": seq, "segType": "user", "content": content
    })
}

/// 建一条带一段正文的对话，返回当前正文版本。
fn seed(root: &Path) -> i64 {
    let conn = open_user_db(root).unwrap();
    let json = serde_json::to_string(&[seg("u1", 1, "q")]).unwrap();
    super::super::save_messages(&conn, "t", &json, 1).unwrap();
    thread_content::revision(&conn, "t").unwrap()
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

#[test]
fn patch_retries_after_busy_timeout_expires() {
    let dir = tempdir().unwrap();
    let base = seed(dir.path());
    let conn = open_user_db(dir.path()).unwrap();
    conn.busy_timeout(SHORT_BUSY_TIMEOUT).unwrap();
    let backoffs_before = backoffs_on_this_thread();
    let holder = hold_write_lock(dir.path());
    let outcome = patch_messages_retrying(&conn, "t", &[seg("u1", 1, "edited")], &[], base);
    holder.join().unwrap();
    conn.busy_timeout(SQLITE_BUSY_TIMEOUT).unwrap();
    let Ok(PatchOutcome::Saved(next)) = outcome else {
        panic!("unexpected {outcome:?}");
    };
    assert!(next > base);
    assert!(
        backoffs_on_this_thread() - backoffs_before > 0,
        "首次撞锁后应退避重做"
    );
}

#[test]
fn conflict_is_not_retried() {
    let dir = tempdir().unwrap();
    let base = seed(dir.path());
    let conn = open_user_db(dir.path()).unwrap();
    let backoffs_before = backoffs_on_this_thread();
    let outcome =
        patch_messages_retrying(&conn, "t", &[seg("u1", 1, "edited")], &[], base - 1).unwrap();
    assert_eq!(outcome, PatchOutcome::Conflict);
    assert_eq!(backoffs_on_this_thread() - backoffs_before, 0);
    assert_eq!(thread_content::revision(&conn, "t").unwrap(), base);
}

/// 退避用尽仍撞锁给专用码（前端据此重发增量）；其他 SQL 错误仍是域级兜底码。
#[test]
fn patch_error_maps_busy_to_dedicated_code() {
    let sqlite = |code| rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(code), None);
    let busy = patch_error(sqlite(rusqlite::ffi::SQLITE_BUSY));
    assert_eq!(busy.code, THREAD_MESSAGES_BUSY);
    assert!(busy.retryable);
    let locked = patch_error(sqlite(rusqlite::ffi::SQLITE_LOCKED));
    assert_eq!(locked.code, THREAD_MESSAGES_BUSY);
    let other = patch_error(sqlite(rusqlite::ffi::SQLITE_CONSTRAINT));
    assert_eq!(
        other.code,
        crate::commands::storage::types::codes::THREAD_OP_FAILED
    );
    assert!(!other.retryable);
}

#[test]
fn refusal_is_not_retried() {
    let dir = tempdir().unwrap();
    let base = seed(dir.path());
    let conn = open_user_db(dir.path()).unwrap();
    let backoffs_before = backoffs_on_this_thread();
    let missing_id = [serde_json::json!({"seqNo": 2})];
    let outcome = patch_messages_retrying(&conn, "t", &missing_id, &[], base).unwrap();
    assert_eq!(outcome, PatchOutcome::Refused(PatchRefusal::MissingId));
    assert_eq!(backoffs_on_this_thread() - backoffs_before, 0);
    assert_eq!(thread_content::revision(&conn, "t").unwrap(), base);
}
