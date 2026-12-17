use super::super::types::ThreadForkOrigin;
use super::*;
use serde_json::json;

fn segment(seq: i64, turn: &str, role: &str, extra: Value) -> Value {
    let mut base = json!({
        "id": format!("seg-p-{seq}"),
        "threadId": "p",
        "turnId": turn,
        "seqNo": seq,
        "role": role,
        "content": format!("c{seq}"),
    });
    if let (Some(obj), Some(more)) = (base.as_object_mut(), extra.as_object()) {
        obj.extend(more.clone());
    }
    base
}

fn parent_raw() -> String {
    json!([
        segment(0, "u1", "user", json!({})),
        segment(1, "a1", "assistant", json!({})),
        segment(2, "a1", "assistant", json!({})),
        segment(3, "u2", "user", json!({})),
        segment(4, "a2", "assistant", json!({})),
    ])
    .to_string()
}

fn parsed(forked: &ForkedSegments) -> Vec<Value> {
    serde_json::from_str(&forked.data).unwrap()
}

#[test]
fn copies_through_the_anchor_turn_and_rewrites_ownership() {
    let forked = fork_segments(&parent_raw(), "p", "c", "a1").unwrap();
    let segments = parsed(&forked);
    assert_eq!(forked.msg_count, 3);
    assert_eq!(
        segments
            .iter()
            .map(|s| s["id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["seg-c-0", "seg-c-1", "seg-c-2"]
    );
    assert!(segments.iter().all(|s| s["threadId"] == "c"));
    assert_eq!(segments[1]["content"], "c1");
    assert_eq!(segments[1]["turnId"], "a1");
}

#[test]
fn unsorted_input_is_cut_by_sequence() {
    let raw = json!([
        segment(4, "a2", "assistant", json!({})),
        segment(1, "a1", "assistant", json!({})),
        segment(0, "u1", "user", json!({})),
    ])
    .to_string();
    let forked = fork_segments(&raw, "p", "c", "a1").unwrap();
    let seqs: Vec<i64> = parsed(&forked).iter().map(seq_no).collect();
    assert_eq!(seqs, [0, 1]);
}

/// 非阻断式上下文压缩设计 §5.1：摘要 metadata 的 `coversThroughSeqNo` 指向原 seqNo，
/// 分叉保留 seqNo，所以复制后仍有效；轮后送达的摘要 seqNo 在截断点之后，不被复制。
#[test]
fn background_summary_survives_fork_only_before_the_cutoff() {
    let summary = |seq: i64, turn: &str| {
        segment(
            seq,
            turn,
            "assistant",
            json!({
                "segType": "summary",
                "metadata": { "coversThroughSeqNo": 1, "background": true },
            }),
        )
    };
    let raw = json!([
        segment(0, "u1", "user", json!({})),
        segment(1, "a1", "assistant", json!({})),
        segment(2, "u2", "user", json!({})),
        segment(3, "a2", "assistant", json!({})),
        summary(4, "a2"),
        segment(5, "u3", "user", json!({})),
        segment(6, "a3", "assistant", json!({})),
        summary(7, "a3"),
    ])
    .to_string();

    let through_a2 = parsed(&fork_segments(&raw, "p", "c", "a2").unwrap());
    let copied = through_a2
        .iter()
        .find(|s| s["segType"] == "summary")
        .expect("summary of the anchor turn is copied");
    assert_eq!(seq_no(copied), 4);
    assert_eq!(copied["metadata"]["coversThroughSeqNo"], 1);
    assert!(through_a2.iter().any(|s| seq_no(s) == 2));

    let through_a1 = parsed(&fork_segments(&raw, "p", "c", "a1").unwrap());
    assert_eq!(through_a1.iter().map(seq_no).collect::<Vec<_>>(), [0, 1]);
    assert!(through_a1.iter().all(|s| s["segType"] != "summary"));
}

#[test]
fn anchor_must_be_an_assistant_turn_of_the_parent() {
    assert_eq!(
        fork_segments(&parent_raw(), "p", "c", "u1").unwrap_err(),
        ForkError::AnchorNotFound
    );
    assert_eq!(
        fork_segments(&parent_raw(), "p", "c", "missing").unwrap_err(),
        ForkError::AnchorNotFound
    );
}

#[test]
fn only_parent_input_image_paths_are_rebased() {
    let raw = json!([
        segment(
            0,
            "u1",
            "user",
            json!({
                "content": r"see D:\conv\p\in\a.png",
                "metadata": { "imageAttachments": [
                    { "path": r"\\?\D:\conv\p\in\a.png", "name": "a.png", "mime_type": "image/png" },
                    { "path": "/home/me/b.png", "name": "b.png", "mime_type": "image/png" },
                ] },
            })
        ),
        segment(1, "a1", "assistant", json!({})),
    ])
    .to_string();
    let segments = parsed(&fork_segments(&raw, "p", "c", "a1").unwrap());
    let images = &segments[0]["metadata"]["imageAttachments"];
    assert_eq!(images[0]["path"], r"\\?\D:\conv\c\in\a.png");
    assert_eq!(images[1]["path"], "/home/me/b.png");
    assert_eq!(segments[0]["content"], r"see D:\conv\p\in\a.png");
}

#[test]
fn input_attachments_are_copied_with_manifest_rebased() {
    let root = tempfile::tempdir().unwrap();
    let parent_in = thread_in_dir(root.path(), "p");
    std::fs::create_dir_all(&parent_in).unwrap();
    std::fs::write(parent_in.join("a.png"), b"img").unwrap();
    let stored = parent_in.join("a.png").to_string_lossy().to_string();
    std::fs::write(
        parent_in.join("manifest.json"),
        serde_json::to_string(&json!([{ "path": stored }])).unwrap(),
    )
    .unwrap();

    copy_input_attachments(root.path(), "p", "c").unwrap();

    let child_in = thread_in_dir(root.path(), "c");
    assert_eq!(std::fs::read(child_in.join("a.png")).unwrap(), b"img");
    let manifest: Value =
        serde_json::from_str(&std::fs::read_to_string(child_in.join("manifest.json")).unwrap())
            .unwrap();
    assert_eq!(
        manifest[0]["path"],
        child_in.join("a.png").to_string_lossy().to_string()
    );
    assert!(parent_in.join("a.png").exists());
}

#[test]
fn missing_input_dir_is_not_an_error() {
    let root = tempfile::tempdir().unwrap();
    copy_input_attachments(root.path(), "p", "c").unwrap();
    assert!(!thread_in_dir(root.path(), "c").exists());
}

fn stored_thread(id: &str, cache_epoch: u64, forked_from: Option<ThreadForkOrigin>) -> ThreadInfo {
    ThreadInfo {
        id: id.into(),
        title: id.into(),
        created_at: 1,
        updated_at: 1,
        is_pinned: false,
        msg_count: 0,
        token_count: 0,
        summary: None,
        workspace_uuid: None,
        cache_epoch,
        history_trim_fingerprint: String::new(),
        structure_fingerprint: String::new(),
        scope_fingerprint: String::new(),
        model_config_fingerprint: String::new(),
        cache_boundary_pending: None,
        usage_segment_id: None,
        mode_signature: None,
        forked_from,
        archived_at: None,
    }
}

#[test]
fn fork_cache_affinity_borrows_parent_identity_only_at_inherited_epoch() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::storage::db::open_user_db(dir.path()).unwrap();
    let origin = ThreadForkOrigin {
        thread_id: "p".into(),
        anchor_turn_id: "a1".into(),
        forked_at: 1,
        cache_epoch: 4,
        subagent_thread_id: None,
    };
    thread_db::upsert_thread(&conn, &stored_thread("c", 1, Some(origin.clone()))).unwrap();
    thread_db::upsert_thread(&conn, &stored_thread("c2", 2, Some(origin))).unwrap();
    thread_db::upsert_thread(&conn, &stored_thread("plain", 1, None)).unwrap();

    assert_eq!(
        fork_cache_affinity(&conn, "c", 1).unwrap(),
        Some(("p".to_string(), 4))
    );
    assert_eq!(fork_cache_affinity(&conn, "c", 2).unwrap(), None);
    assert_eq!(fork_cache_affinity(&conn, "c2", 1).unwrap(), None);
    assert_eq!(fork_cache_affinity(&conn, "plain", 1).unwrap(), None);
    assert_eq!(fork_cache_affinity(&conn, "missing", 1).unwrap(), None);
}
