use super::*;
use rusqlite::ffi;
use std::sync::mpsc;
use std::time::Duration;

const FIRST_ID: &str = "4f6a2b0e-9c1d-4e5f-8a7b-0c1d2e3f4a5b";
const SECOND_ID: &str = "7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a";
/// 另一连接占住写锁的时长：远小于 `SQLITE_BUSY_TIMEOUT`，登记应在等锁窗口内拿到锁。
const SHORT_HOLD: Duration = Duration::from_millis(300);

fn begin(root: &Path, request_id: &str) -> Result<bool, String> {
    begin_local_request(
        root,
        request_id,
        "agent.turn.daily",
        "agent_turn",
        1,
        "unavailable",
    )
}

fn ledger_rows(root: &Path, request_id: &str) -> i64 {
    open_user_db(root)
        .expect("open")
        .query_row(
            "SELECT COUNT(*) FROM quota_request_ledger WHERE request_id=?1",
            [request_id],
            |row| row.get(0),
        )
        .expect("count")
}

#[test]
fn busy_sqlite_errors_map_to_the_dedicated_code() {
    for code in [
        ffi::SQLITE_BUSY,
        ffi::SQLITE_LOCKED,
        ffi::SQLITE_BUSY_SNAPSHOT,
    ] {
        let error = rusqlite::Error::SqliteFailure(ffi::Error::new(code), None);
        let text = ledger_error(&error);
        assert_eq!(ledger_error_code(&text), QUOTA_LEDGER_BUSY, "{text}");
    }
    let constraint = rusqlite::Error::SqliteFailure(ffi::Error::new(ffi::SQLITE_CONSTRAINT), None);
    assert_eq!(
        ledger_error_code(&ledger_error(&constraint)),
        QUOTA_LEDGER_ERROR
    );
    // 没经过 ledger_error 的 SQLite 原文，冒号前不是错误码，也兜底成 QUOTA_LEDGER_ERROR。
    assert_eq!(
        ledger_error_code("Error code 19: constraint failed"),
        QUOTA_LEDGER_ERROR
    );
}

#[test]
fn begin_waits_out_a_short_write_lock_and_records_once() {
    let root = tempfile::tempdir().expect("root");
    // 先建好库与表，避免占锁线程与登记同时做首次迁移。
    assert!(begin(root.path(), FIRST_ID).expect("first begin"));
    let (locked_tx, locked_rx) = mpsc::channel();
    let holder_root = root.path().to_path_buf();
    let holder = std::thread::spawn(move || {
        let conn = open_user_db(&holder_root).expect("holder open");
        conn.execute_batch("BEGIN IMMEDIATE")
            .expect("hold write lock");
        locked_tx.send(()).expect("signal");
        std::thread::sleep(SHORT_HOLD);
        conn.execute_batch("COMMIT").expect("release write lock");
    });
    locked_rx.recv().expect("lock held");
    assert!(begin(root.path(), SECOND_ID).expect("begin after lock released"));
    holder.join().expect("holder thread");
    assert_eq!(ledger_rows(root.path(), SECOND_ID), 1);
    // 同一 request_id、同一载荷重发是幂等的：不报错、不重复登记。
    assert!(!begin(root.path(), SECOND_ID).expect("idempotent resend"));
    assert_eq!(ledger_rows(root.path(), SECOND_ID), 1);
}

#[test]
fn registering_prunes_only_settled_rows_past_retention() {
    let root = tempfile::tempdir().expect("root");
    assert!(begin(root.path(), FIRST_ID).expect("create ledger"));
    let old = chrono::Utc::now().timestamp_millis() - SETTLED_RETENTION_MS - 1;
    let recent = chrono::Utc::now().timestamp_millis();
    let rows = [
        ("old-committed", "committed", old),
        ("old-failed", "failed", old),
        ("old-pending", "pending", old),
        ("old-reserved", "reserved", old),
        ("recent-committed", "committed", recent),
    ];
    {
        let conn = open_user_db(root.path()).expect("open");
        for (id, state, at) in rows {
            conn.execute(
                "INSERT INTO quota_request_ledger
                   (request_id,capability,snapshot_revision,created_at,state,updated_at)
                 VALUES (?1,'agent.turn.daily','r',?2,?3,?2)",
                params![id, at, state],
            )
            .expect("seed");
        }
    }
    assert!(begin(root.path(), SECOND_ID).expect("begin prunes"));
    for (id, expected) in [
        ("old-committed", 0),
        ("old-failed", 0),
        ("old-pending", 1),
        ("old-reserved", 1),
        ("recent-committed", 1),
    ] {
        assert_eq!(ledger_rows(root.path(), id), expected, "{id}");
    }
}

#[test]
fn invalid_request_keeps_its_own_code() {
    let root = tempfile::tempdir().expect("root");
    let error = begin(root.path(), "not-a-uuid").expect_err("invalid id");
    assert_eq!(ledger_error_code(&error), QUOTA_REQUEST_INVALID);
}
