use serde_json::{json, Value};
use tempfile::tempdir;

use super::super::types::ThreadInfo;
use super::*;
use crate::storage::db::open_user_db;

const THREAD: &str = "t-branch";
const STORED_EPOCH: u64 = 4;

fn row(cache_epoch: u64) -> ThreadInfo {
    ThreadInfo {
        id: THREAD.into(),
        title: "branch".into(),
        created_at: 1,
        updated_at: 2,
        is_pinned: false,
        msg_count: 0,
        token_count: 0,
        summary: None,
        workspace_uuid: None,
        cache_epoch,
        history_trim_fingerprint: "trim".into(),
        structure_fingerprint: "structure".into(),
        scope_fingerprint: String::new(),
        model_config_fingerprint: String::new(),
        cache_boundary_pending: None,
        usage_segment_id: None,
        mode_signature: None,
        forked_from: None,
        archived_at: None,
    }
}

fn seg(id: &str, turn: &str, seq: i64, seg_type: &str) -> Value {
    let role = if seg_type == "user" {
        "user"
    } else {
        "assistant"
    };
    json!({
        "id": id, "turnId": turn, "seqNo": seq, "createdAt": seq,
        "role": role, "segType": seg_type, "content": id,
    })
}

/// 两轮对话：第二轮的用户段序号是 3（存储顺序故意打乱，备份要排好）。
fn two_turns() -> Vec<Value> {
    vec![
        seg("u1", "turn-1", 1, "user"),
        seg("u2", "turn-2", 3, "user"),
        seg("a1", "turn-1", 2, "text"),
        seg("a2", "turn-2", 4, "text"),
    ]
}

fn ids(segments: &[Value]) -> Vec<&str> {
    segments
        .iter()
        .map(|segment| segment["id"].as_str().unwrap_or_default())
        .collect()
}

#[test]
fn cut_keeps_only_segments_before_the_edited_user_segment() {
    let cut = cut(&two_turns(), "turn-2").expect("turn-2 has a user segment");
    assert_eq!(ids(&cut.kept), ["u1", "a1"]);
    assert_eq!(ids(&cut.backup), ["u1", "a1", "u2", "a2"]);
}

#[test]
fn cut_from_the_first_turn_keeps_nothing() {
    let cut = cut(&two_turns(), "turn-1").expect("turn-1 has a user segment");
    assert!(cut.kept.is_empty());
}

#[test]
fn cut_needs_a_user_segment_of_that_turn() {
    assert_eq!(cut(&two_turns(), "turn-missing"), None);
    let only_reply = vec![seg("a1", "turn-1", 2, "text")];
    assert_eq!(cut(&only_reply, "turn-1"), None);
}

#[test]
fn boundary_uses_the_stored_epoch_and_never_below_one() {
    assert_eq!(
        boundary_json(STORED_EPOCH).unwrap(),
        r#"{"reason":"branch_resend","baseCacheEpoch":4}"#
    );
    assert_eq!(
        boundary_json(0).unwrap(),
        r#"{"reason":"branch_resend","baseCacheEpoch":1}"#
    );
}

fn seeded() -> (tempfile::TempDir, Connection) {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    thread_db::upsert_thread(&conn, &row(STORED_EPOCH)).unwrap();
    let data = serde_json::to_string(&two_turns()).unwrap();
    thread_db::save_messages(&conn, THREAD, &data, 4).unwrap();
    (root, conn)
}

fn stored_backup(conn: &Connection) -> Option<Vec<Value>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT content_json FROM thread_backup WHERE thread_id = ?1",
            [THREAD],
            |row| row.get(0),
        )
        .ok();
    raw.map(|raw| serde_json::from_str(&raw).unwrap())
}

#[test]
fn branch_writes_the_backup_boundary_and_truncated_history() {
    let (_root, conn) = seeded();

    assert!(branch_in(&conn, THREAD, "turn-2").unwrap());

    let backup = stored_backup(&conn).expect("backup written");
    assert_eq!(ids(&backup), ["u1", "a1", "u2", "a2"]);
    let raw = thread_db::load_messages(&conn, THREAD).unwrap();
    let kept: Vec<Value> = serde_json::from_str(&raw).unwrap();
    assert_eq!(ids(&kept), ["u1", "a1"]);
    let stored = thread_db::get_thread(&conn, THREAD).unwrap().unwrap();
    assert_eq!(
        stored.cache_boundary_pending.as_deref(),
        Some(r#"{"reason":"branch_resend","baseCacheEpoch":4}"#)
    );
    assert_eq!(stored.structure_fingerprint, "");
    assert_eq!(stored.history_trim_fingerprint, "");
    assert_eq!(stored.msg_count, 2);
}

#[test]
fn branch_without_the_user_segment_writes_nothing() {
    let (_root, conn) = seeded();

    assert!(!branch_in(&conn, THREAD, "turn-missing").unwrap());

    assert_eq!(stored_backup(&conn), None);
    let raw = thread_db::load_messages(&conn, THREAD).unwrap();
    let all: Vec<Value> = serde_json::from_str(&raw).unwrap();
    assert_eq!(all.len(), 4);
    let stored = thread_db::get_thread(&conn, THREAD).unwrap().unwrap();
    assert_eq!(stored.cache_boundary_pending, None);
    assert_eq!(stored.structure_fingerprint, "structure");
}

#[test]
fn branch_on_a_missing_thread_writes_nothing() {
    let root = tempdir().unwrap();
    let conn = open_user_db(root.path()).unwrap();
    assert!(!branch_in(&conn, THREAD, "turn-2").unwrap());
    assert_eq!(stored_backup(&conn), None);
}
