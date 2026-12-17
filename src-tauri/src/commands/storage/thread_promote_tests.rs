use super::*;
use serde_json::json;

fn segment(thread: &str, seq: i64, turn: &str, role: &str) -> Value {
    json!({
        "id": format!("seg-{thread}-{seq}"),
        "threadId": thread,
        "turnId": turn,
        "seqNo": seq,
        "role": role,
        "content": format!("{thread}{seq}"),
    })
}

fn parent_raw() -> String {
    json!([
        segment("p", 0, "u1", "user"),
        segment("p", 1, "a1", "assistant"),
        segment("p", 2, "u2", "user"),
        segment("p", 3, "a2", "assistant"),
    ])
    .to_string()
}

fn subagent_raw() -> String {
    json!([
        segment("subagent-x", 2, "subagent-x-w2-run", "assistant"),
        segment("subagent-x", 0, "subagent-x-w1-task", "user"),
        segment("subagent-x", 1, "subagent-x-w2-task", "user"),
        segment("subagent-x", 3, "subagent-x-w1-run", "assistant"),
    ])
    .to_string()
}

fn parsed(promoted: &PromotedSegments) -> Vec<Value> {
    serde_json::from_str(&promoted.data).unwrap()
}

fn contents(segments: &[Value]) -> Vec<&str> {
    segments
        .iter()
        .map(|s| s["content"].as_str().unwrap())
        .collect()
}

#[test]
fn without_memory_copies_the_whole_subagent_thread_in_order() {
    let promoted = promote_segments(None, &subagent_raw(), "n", "w2").unwrap();
    let segments = parsed(&promoted);
    assert_eq!(
        contents(&segments),
        ["subagent-x0", "subagent-x1", "subagent-x2", "subagent-x3"]
    );
    assert_eq!(promoted.msg_count, 4);
    assert!(segments.iter().all(|s| s["threadId"] == "n"));
}

#[test]
fn with_memory_prepends_the_parent_through_the_dispatching_turn_and_keeps_only_this_run() {
    let raw = parent_raw();
    let promoted = promote_segments(Some((&raw, "p", "a1")), &subagent_raw(), "n", "w2").unwrap();
    let segments = parsed(&promoted);
    assert_eq!(
        contents(&segments),
        ["p0", "p1", "subagent-x1", "subagent-x2"]
    );
    let roles: Vec<&str> = segments
        .iter()
        .map(|s| s["role"].as_str().unwrap())
        .collect();
    assert_eq!(roles, ["user", "assistant", "user", "assistant"]);
}

#[test]
fn ids_and_sequence_are_renumbered_so_parent_and_child_never_collide() {
    let raw = parent_raw();
    let promoted = promote_segments(Some((&raw, "p", "a2")), &subagent_raw(), "n", "w1").unwrap();
    let segments = parsed(&promoted);
    let ids: Vec<&str> = segments.iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(
        ids,
        ["seg-n-0", "seg-n-1", "seg-n-2", "seg-n-3", "seg-n-4", "seg-n-5"]
    );
    let seqs: Vec<i64> = segments.iter().map(seq_no).collect();
    assert_eq!(seqs, [0, 1, 2, 3, 4, 5]);
}

#[test]
fn missing_anchor_or_empty_run_is_rejected() {
    let raw = parent_raw();
    assert_eq!(
        promote_segments(Some((&raw, "p", "gone")), &subagent_raw(), "n", "w1").unwrap_err(),
        ForkError::AnchorNotFound
    );
    assert!(matches!(
        promote_segments(Some((&raw, "p", "a1")), &subagent_raw(), "n", "w9"),
        Err(ForkError::Parse(_))
    ));
    assert!(matches!(
        promote_segments(None, "[]", "n", "w1"),
        Err(ForkError::Parse(_))
    ));
}

#[test]
fn promoted_thread_without_anchor_does_not_borrow_parent_cache() {
    use super::super::thread_fork::fork_cache_affinity;
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::storage::db::open_user_db(dir.path()).unwrap();
    let mut thread = ThreadInfo {
        id: "n".into(),
        title: "t".into(),
        created_at: 1,
        updated_at: 1,
        is_pinned: false,
        msg_count: 0,
        token_count: 0,
        summary: None,
        workspace_uuid: None,
        cache_epoch: 1,
        history_trim_fingerprint: String::new(),
        structure_fingerprint: String::new(),
        scope_fingerprint: String::new(),
        model_config_fingerprint: String::new(),
        cache_boundary_pending: None,
        usage_segment_id: None,
        mode_signature: None,
        forked_from: Some(ThreadForkOrigin {
            thread_id: "p".into(),
            anchor_turn_id: String::new(),
            forked_at: 1,
            cache_epoch: 2,
            subagent_thread_id: Some("subagent-x".into()),
        }),
        archived_at: None,
    };
    thread_db::upsert_thread(&conn, &thread).unwrap();
    assert_eq!(fork_cache_affinity(&conn, "n", 1).unwrap(), None);

    thread.forked_from.as_mut().unwrap().anchor_turn_id = "a1".into();
    thread_db::upsert_thread(&conn, &thread).unwrap();
    assert_eq!(
        fork_cache_affinity(&conn, "n", 1).unwrap(),
        Some(("p".to_string(), 2))
    );
    let stored = thread_db::get_thread(&conn, "n").unwrap().unwrap();
    assert_eq!(
        stored.forked_from.unwrap().subagent_thread_id.as_deref(),
        Some("subagent-x")
    );
}
