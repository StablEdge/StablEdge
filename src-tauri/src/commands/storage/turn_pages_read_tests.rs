use rusqlite::Connection;
use serde_json::{json, Value};

use super::*;

fn db_with(raw: &Value) -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::storage::db::open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at) VALUES ('t', '', '{}', '1')",
        [],
    )
    .unwrap();
    crate::storage::db::thread_content::write(&conn, "t", &raw.to_string()).unwrap();
    (dir, conn)
}

fn sample() -> Value {
    json!([
        {"id": "f-0", "turnId": "t-f", "seqNo": 1, "role": "assistant", "segType": "assistant_final", "content": "forked"},
        {"id": "u-1", "turnId": "t-1", "seqNo": 2, "role": "user", "segType": "user", "content": "q1"},
        {"id": "a-1", "turnId": "t-1", "seqNo": 3, "role": "assistant", "segType": "assistant_final",
         "content": "a1", "metadata": {"modelKey": "m1"}},
        {"id": "u-2", "turnId": "t-2", "seqNo": 4, "role": "user", "segType": "user", "content": "q2",
         "metadata": {"systemOrigin": "peer_message", "peerMessages": [{"from_title": "维护者"}]}},
        {"id": "a-2", "turnId": "t-2", "seqNo": 5, "role": "assistant", "segType": "assistant_final", "content": "a2"}
    ])
}

fn ids(segments: &[Value]) -> Vec<&str> {
    segments.iter().map(|s| s["id"].as_str().unwrap()).collect()
}

#[test]
fn starts_list_every_user_turn_after_a_lead_turn() {
    let (_dir, conn) = db_with(&sample());
    let starts = starts_on(&conn, "t").unwrap();
    let turn_ids: Vec<&str> = starts.iter().map(|s| s.turn_id.as_str()).collect();
    assert_eq!(turn_ids, ["t-f", "t-1", "t-2"]);
    assert_eq!(starts[0].origin.source, SOURCE_SYSTEM);
    assert_eq!(starts[0].seq, 1);
    assert_eq!(starts[1].model_key.as_deref(), Some("m1"));
    assert_eq!(starts[1].content, "q1");
    assert_eq!(starts[2].origin.source, "peer");
}

#[test]
fn no_lead_turn_when_the_thread_starts_with_a_user_segment() {
    let raw = json!([
        {"id": "u-1", "turnId": "t-1", "seqNo": 1, "role": "user", "segType": "user", "content": "q"},
        {"id": "a-1", "turnId": "t-1", "seqNo": 2, "role": "assistant", "segType": "assistant_final", "content": "a"}
    ]);
    let (_dir, conn) = db_with(&raw);
    let starts = starts_on(&conn, "t").unwrap();
    assert_eq!(starts.len(), 1);
    assert_eq!(starts[0].turn_id, "t-1");
}

#[test]
fn segments_are_cut_by_turn_boundaries() {
    let (_dir, conn) = db_with(&sample());
    assert_eq!(
        ids(&segments_on(&conn, "t", 2, Some(4)).unwrap()),
        ["u-1", "a-1"]
    );
    assert_eq!(
        ids(&segments_on(&conn, "t", 4, None).unwrap()),
        ["u-2", "a-2"]
    );
    assert_eq!(ids(&segments_on(&conn, "t", 1, Some(2)).unwrap()), ["f-0"]);
}

#[test]
fn empty_thread_has_no_turns() {
    let (_dir, conn) = db_with(&json!([]));
    assert!(starts_on(&conn, "t").unwrap().is_empty());
    assert!(segments_on(&conn, "t", 0, None).unwrap().is_empty());
}
