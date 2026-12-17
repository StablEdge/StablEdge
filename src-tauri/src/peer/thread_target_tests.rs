use rusqlite::Connection;
use tempfile::{tempdir, TempDir};

use crate::peer::receipt::outcome_json;
use crate::peer::service::send;
use crate::peer::types::codes;
use crate::recall::thread_ref::tests::{seed_threads, HIDDEN, SUBAGENT, TWIN_A, TWIN_B, UNIQUE};
use crate::recall::thread_ref::THREAD_CANDIDATES_MAX;
use crate::storage::db::open_user_db;

const NOW: i64 = 1_000_000;

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    seed_threads(&conn);
    (dir, conn)
}

#[test]
fn unique_prefix_sends_to_the_full_id_and_echoes_it() {
    let (_dir, conn) = setup();
    let sent = send(&conn, TWIN_A, &UNIQUE[..15], "你好", NOW).unwrap();
    assert_eq!(sent.to_thread_id, UNIQUE);
    let body = outcome_json(&Ok(sent));
    assert_eq!(body["to_thread_id"], UNIQUE);
    assert_eq!(body["resolved_thread_id"], UNIQUE);
    assert_eq!(body["resolved_title"], "唯一对话");
    assert_eq!(body["resolved_workspace_name"], "主项目");
}

#[test]
fn full_id_receipt_is_unchanged() {
    let (_dir, conn) = setup();
    let body = outcome_json(&send(&conn, TWIN_A, UNIQUE, "你好", NOW));
    assert_eq!(body["ok"], true);
    assert!(body.get("resolved_thread_id").is_none());
    for hidden in [HIDDEN, SUBAGENT] {
        let error = send(&conn, TWIN_A, hidden, "x", NOW).unwrap_err();
        assert_eq!(error.code, codes::THREAD_NOT_FOUND);
        assert!(error.thread_candidates.is_empty());
    }
}

#[test]
fn ambiguous_prefix_is_not_sent_and_lists_candidates() {
    let (_dir, conn) = setup();
    let error = send(&conn, UNIQUE, "thread-77aa88bb", "x", NOW).unwrap_err();
    assert_eq!(error.code, codes::THREAD_ID_AMBIGUOUS);
    let body = outcome_json(&Err(error));
    let candidates = body["error"]["candidates"].as_array().unwrap();
    assert_eq!(candidates.len(), 2);
    assert!(candidates.len() <= THREAD_CANDIDATES_MAX);
    assert_eq!(candidates[0]["thread_id"], TWIN_B);
    assert_eq!(candidates[1]["thread_id"], TWIN_A);
    assert_eq!(candidates[1]["workspace_name"], "主项目");
    assert_eq!(candidates[1]["updated_at"], 100);
    let queued: i64 = conn
        .query_row("SELECT COUNT(*) FROM peer_message", [], |row| row.get(0))
        .unwrap();
    assert_eq!(queued, 0, "歧义时什么都不发");
}

#[test]
fn hidden_prefix_and_too_short_fail_as_not_found() {
    let (_dir, conn) = setup();
    for short in ["deadbeef", "subagent-deadbeef", "0a1b2c3"] {
        let error = send(&conn, UNIQUE, short, "x", NOW).unwrap_err();
        assert_eq!(error.code, codes::THREAD_NOT_FOUND, "{short}");
        assert!(error.message.contains("complete thread id is required"));
        assert!(error
            .thread_candidates
            .iter()
            .all(|c| c.thread_id != HIDDEN && c.thread_id != SUBAGENT));
    }
}

#[test]
fn prefix_resolving_to_the_sender_is_a_self_target() {
    let (_dir, conn) = setup();
    let error = send(&conn, UNIQUE, &UNIQUE[..16], "x", NOW).unwrap_err();
    assert_eq!(error.code, codes::SELF_TARGET);
}
