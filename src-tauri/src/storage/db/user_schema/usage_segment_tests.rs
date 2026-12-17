use super::*;
use crate::storage::db::constants::USER_DB_FILE;
use crate::storage::db::open_user_db;
use rusqlite::{Transaction, TransactionBehavior};
use std::path::Path;
use std::sync::mpsc;
use std::time::Instant;
use tempfile::tempdir;

const THREAD_ID: &str = "thread-usage";
const MODE: &str = "mode-a";
const FALLBACK: &str = "usage-segment-fallback";
/// 外部连接占锁时，降级必须在这个时限内返回（最坏约 3.3 秒）。
const DEGRADE_DEADLINE: Duration = Duration::from_secs(5);

fn insert_thread(conn: &Connection, segment: Option<&str>, signature: Option<&str>) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, \
         usage_segment_id, mode_signature) VALUES (?1, '', '{}', '1', 1, 0, ?2, ?3)",
        params![THREAD_ID, segment, signature],
    )
    .unwrap();
}

fn stored(conn: &Connection) -> (Option<String>, Option<String>) {
    conn.query_row(
        "SELECT usage_segment_id, mode_signature FROM thread WHERE id = ?1",
        [THREAD_ID],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .unwrap()
}

fn total_changes(conn: &Connection) -> i64 {
    conn.query_row("SELECT total_changes()", [], |row| row.get(0))
        .unwrap()
}

fn busy_timeout_ms(conn: &Connection) -> i64 {
    conn.pragma_query_value(None, "busy_timeout", |row| row.get(0))
        .unwrap()
}

/// 另起连接持有 `user.db` 写锁，直到返回的发送端发出信号（或被丢弃）。
fn hold_write_lock(root: &Path) -> (mpsc::Sender<()>, std::thread::JoinHandle<()>) {
    let path = root.join(USER_DB_FILE);
    let (ready_tx, ready_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let handle = std::thread::spawn(move || {
        let conn = Connection::open(path).unwrap();
        let tx = Transaction::new_unchecked(&conn, TransactionBehavior::Immediate).unwrap();
        ready_tx.send(()).unwrap();
        let _ = release_rx.recv();
        tx.commit().unwrap();
    });
    ready_rx.recv().unwrap();
    (release_tx, handle)
}

#[test]
fn unchanged_segment_and_mode_skip_the_write() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_thread(&conn, Some("seg-1"), Some(MODE));
    let before = total_changes(&conn);
    let selected = resolve_thread_usage_segment(&conn, THREAD_ID, None, MODE, FALLBACK).unwrap();
    assert_eq!(selected, "seg-1");
    assert_eq!(total_changes(&conn) - before, 0, "值没变时不应 UPDATE");
}

#[test]
fn changed_mode_writes_fallback_segment() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_thread(&conn, Some("seg-1"), Some("mode-old"));
    let selected = resolve_thread_usage_segment(&conn, THREAD_ID, None, MODE, FALLBACK).unwrap();
    assert_eq!(selected, FALLBACK);
    assert_eq!(
        stored(&conn),
        (Some(FALLBACK.to_owned()), Some(MODE.to_owned()))
    );
}

#[test]
fn busy_write_degrades_and_returns_selected_segment() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_thread(&conn, Some("seg-1"), Some(MODE));
    let original_timeout = busy_timeout_ms(&conn);
    let (release, holder) = hold_write_lock(dir.path());
    let started = Instant::now();
    let selected =
        resolve_thread_usage_segment(&conn, THREAD_ID, Some("seg-2"), MODE, FALLBACK).unwrap();
    let elapsed = started.elapsed();
    release.send(()).unwrap();
    holder.join().unwrap();
    assert_eq!(selected, "seg-2");
    assert!(elapsed < DEGRADE_DEADLINE, "降级耗时 {elapsed:?}");
    // 没写进去：库里仍是旧段；连接的 busy_timeout 已恢复原值。
    assert_eq!(
        stored(&conn),
        (Some("seg-1".to_owned()), Some(MODE.to_owned()))
    );
    assert_eq!(busy_timeout_ms(&conn), original_timeout);
}

#[test]
fn missing_thread_still_reports_no_rows() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let error =
        resolve_thread_usage_segment(&conn, THREAD_ID, Some("seg-2"), MODE, FALLBACK).unwrap_err();
    assert!(matches!(error, rusqlite::Error::QueryReturnedNoRows));
}
