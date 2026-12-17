use super::*;
use crate::storage::db::thread_error_notice::ThreadErrorNoticeRow;
use crate::storage::db::turn_interrupt::InterruptRecord;
use crate::storage::db::{open_user_db, thread_content};
use tempfile::tempdir;

const REPORT: &str = r#"{"time":"2026-10-23T08:00:00.000Z","thread":"t","stream":"s1","code":"UPSTREAM_TIMEOUT","known":true,"message":"上游超时","retryable":true}"#;

fn add_thread(conn: &Connection, id: &str, hidden: i64, updated_at: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, workspace_uuid) \
         VALUES (?1, ?1, '{}', ?3, 100, ?2, 'ws-1')",
        rusqlite::params![id, hidden, updated_at],
    )
    .unwrap();
}

fn add_notice(conn: &Connection, id: &str, updated_at_ms: i64) {
    let row = ThreadErrorNoticeRow {
        thread_id: id.into(),
        stream_id: "s1".into(),
        code: "UPSTREAM_TIMEOUT".into(),
        report_json: REPORT.into(),
        created_at_ms: updated_at_ms,
        updated_at_ms,
    };
    assert!(thread_error_notice::upsert(conn, &row).unwrap());
}

#[test]
fn normalizes_and_bounds_thread_ids() {
    let ids = vec![" a ".to_string(), "b".into(), "a".into(), "".into()];
    assert_eq!(normalize_thread_ids(&ids).unwrap(), vec!["a", "b"]);
    assert!(normalize_thread_ids(&[" ".to_string()])
        .unwrap_err()
        .starts_with(RECALL_RESULT_LIMIT_EXCEEDED));
    let many: Vec<String> = (0..=STATUS_MAX_THREADS).map(|i| format!("t{i}")).collect();
    assert!(normalize_thread_ids(&many).is_err());
}

#[test]
fn hidden_and_missing_threads_are_not_visible() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    add_thread(&conn, "sub", 1, "100");
    for id in ["sub", "ghost"] {
        let facts = thread_status_facts(&conn, id).unwrap();
        assert!(!facts.visible);
        assert_eq!(facts.code.as_deref(), Some(CONVERSATION_NOT_VISIBLE));
        assert!(facts.error.is_none());
    }
}

#[test]
fn idle_thread_reports_only_last_activity() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    add_thread(&conn, "t", 0, "1700000000000");
    let facts = thread_status_facts(&conn, "t").unwrap();
    assert!(facts.visible);
    assert_eq!(facts.workspace_uuid.as_deref(), Some("ws-1"));
    assert!(facts.error.is_none());
    assert!(facts.interrupt.is_none());
    assert_eq!(facts.last_activity_at_ms, Some(1_700_000_000_000));
}

#[test]
fn error_report_is_returned_verbatim_and_bumps_activity() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    add_thread(&conn, "t", 0, "100");
    add_notice(&conn, "t", 5_000);
    let facts = thread_status_facts(&conn, "t").unwrap();
    let expected: Value = serde_json::from_str(REPORT).unwrap();
    assert_eq!(facts.error, Some(expected));
    assert_eq!(facts.last_activity_at_ms, Some(5_000));
}

#[test]
fn running_interrupt_row_is_reported_as_app_exit() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    add_thread(&conn, "t", 0, "100");
    let record = InterruptRecord {
        at_ms: 9_000,
        ..InterruptRecord::default()
    };
    turn_interrupt::begin(&conn, "t", "a-1", &record).unwrap();
    let interrupt = thread_status_facts(&conn, "t").unwrap().interrupt.unwrap();
    assert!(interrupt.running);
    assert_eq!(interrupt.reason, REASON_APP_EXIT);
    assert_eq!(interrupt.assistant_turn_id, "a-1");

    let stopped = InterruptRecord {
        reason: "network".into(),
        at_ms: 9_500,
        ..InterruptRecord::default()
    };
    turn_interrupt::mark_interrupted(&conn, "t", "a-1", &stopped).unwrap();
    let facts = thread_status_facts(&conn, "t").unwrap();
    let interrupt = facts.interrupt.unwrap();
    assert!(!interrupt.running);
    assert_eq!(interrupt.reason, "network");
    assert_eq!(facts.last_activity_at_ms, Some(9_500));
}

#[test]
fn visible_thread_carries_extras_and_missing_one_omits_them() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    add_thread(&conn, "t", 0, "100");
    let reply = serde_json::json!({"id": "a1", "seqNo": 1, "segType": "assistant_final", "content": "done"});
    thread_content::write_segments(&conn, "t", &[reply]).unwrap();
    let facts = thread_status_facts(&conn, "t").unwrap();
    let body = serde_json::to_value(&facts).unwrap();
    assert_eq!(body["last_reply"]["summary"], "done");
    assert_eq!(body["last_reply"]["kind"], "final");
    assert!(body.get("todo").is_none());
    assert!(body.get("peer_replies").is_none());
    let missing = serde_json::to_value(thread_status_facts(&conn, "ghost").unwrap()).unwrap();
    for key in ["todo", "last_reply", "peer_replies"] {
        assert!(missing.get(key).is_none());
    }
}

#[test]
fn unparsable_report_degrades_to_no_error() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    add_thread(&conn, "t", 0, "100");
    conn.execute(
        "INSERT INTO thread_error_notice \
         (thread_id, stream_id, code, report_json, created_at_ms, updated_at_ms) \
         VALUES ('t', '', 'X', 'not json', 1, 1)",
        [],
    )
    .unwrap();
    assert!(thread_status_facts(&conn, "t").unwrap().error.is_none());
}
