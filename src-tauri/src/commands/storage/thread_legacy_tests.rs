use super::*;
use crate::commands::storage::thread_db::{load_messages, save_messages};
use crate::storage::db::open_user_db;
use serde_json::json;
use tempfile::tempdir;

fn legacy_rich() -> String {
    json!([
        {"id": "u1", "role": "user", "content": "hi", "timestamp": 10},
        {
            "id": "a1",
            "role": "assistant",
            "content": "done",
            "timestamp": 11,
            "thinkingContent": "think",
            "toolCalls": [{"tool": "shell", "input": "{}", "output": "ok"}]
        },
        {"id": "u2", "role": "user", "content": "again", "timestamp": 12}
    ])
    .to_string()
}

#[test]
fn converts_legacy_messages_with_the_frontend_split_rules() {
    let segments = normalize_thread_content("t1", &legacy_rich()).expect("legacy needs migration");
    let kinds: Vec<_> = segments
        .iter()
        .map(|s| s["segType"].as_str().unwrap())
        .collect();
    assert_eq!(
        kinds,
        [
            "user",
            "thinking",
            "tool_call",
            "tool_result",
            "assistant_final",
            "user"
        ]
    );
    let seqs: Vec<_> = segments
        .iter()
        .map(|s| s["seqNo"].as_i64().unwrap())
        .collect();
    assert_eq!(seqs, [1, 2, 3, 4, 5, 6]);
    assert_eq!(segments[0]["id"], "seg-t1-1");
    assert_eq!(segments[1]["turnId"], "legacy-a1");
    assert_eq!(segments[2]["toolCallId"], "a1:tool:0");
    assert_eq!(segments[3]["toolName"], "shell");
    assert!(segments.iter().all(|s| s["threadId"] == "t1"));
}

#[test]
fn leaves_complete_segments_untouched() {
    let raw = json!([
        {"id": "s1", "threadId": "t1", "turnId": "x", "seqNo": 1, "segType": "user", "role": "user"}
    ])
    .to_string();
    assert!(normalize_thread_content("t1", &raw).is_none());
}

#[test]
fn repairs_segments_missing_fields_without_renumbering_the_rest() {
    let raw = json!([
        {"id": "s1", "threadId": "t1", "turnId": "x", "seqNo": 4, "segType": "user", "role": "user"},
        {"id": "s2", "threadId": "t1", "seqNo": 5, "segType": "assistant_final", "role": "assistant"},
        {"id": "s3", "turnId": "y", "segType": "assistant_final", "role": "assistant"}
    ])
    .to_string();
    let segments = normalize_thread_content("t1", &raw).expect("partial segments need repair");
    assert_eq!(segments[0]["seqNo"], 4);
    assert_eq!(segments[1]["turnId"], "legacy-s2");
    assert_eq!(segments[2]["threadId"], "t1");
    assert_eq!(segments[2]["seqNo"], 6);
}

#[test]
fn skips_threads_with_unrecognized_items() {
    assert!(normalize_thread_content("t1", r#"[{"id":"m1"}]"#).is_none());
    assert!(normalize_thread_content("t1", "not json").is_none());
}

#[test]
fn migrates_once_and_keeps_sidebar_order() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    save_messages(&conn, "old", &legacy_rich(), 3).unwrap();
    conn.execute("UPDATE thread SET updated_at = 42 WHERE id = 'old'", [])
        .unwrap();

    ensure_segments_normalized(&conn).unwrap();

    let stored: Vec<Value> = serde_json::from_str(&load_messages(&conn, "old").unwrap()).unwrap();
    assert_eq!(stored.len(), 6);
    let (updated_at, msg_count): (i64, i64) = conn
        .query_row(
            "SELECT CAST(updated_at AS INTEGER), msg_count FROM thread WHERE id = 'old'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!((updated_at, msg_count), (42, 6));

    save_messages(&conn, "later", &legacy_rich(), 3).unwrap();
    ensure_segments_normalized(&conn).unwrap();
    let later: Vec<Value> = serde_json::from_str(&load_messages(&conn, "later").unwrap()).unwrap();
    assert_eq!(later.len(), 3, "migration is one-shot");
}
