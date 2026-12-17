//! 分叉判拒与分叉点：口径同图形版 `threadForkAction.test.ts`。
use serde_json::{json, Value};

use super::*;

fn parent(id: &str, workspace: Option<&str>) -> ThreadInfo {
    serde_json::from_value(json!({
        "id": id, "title": "周报", "created_at": 1, "updated_at": 2, "is_pinned": false,
        "msg_count": 4, "token_count": 0, "summary": null, "workspace_uuid": workspace,
        "cache_epoch": 1, "history_trim_fingerprint": "", "structure_fingerprint": "",
        "scope_fingerprint": "", "model_config_fingerprint": "", "cache_boundary_pending": null,
        "usage_segment_id": null, "mode_signature": null, "forked_from": null, "archived_at": null,
    }))
    .expect("thread info")
}

fn seg(seq: i64, role: &str, turn: &str) -> Value {
    json!({ "seqNo": seq, "role": role, "turnId": turn, "segType": "text" })
}

fn active_plan_seg(seq: i64, turn: &str) -> Value {
    json!({
        "seqNo": seq, "role": "assistant", "turnId": turn, "segType": "plan",
        "metadata": { "plan": { "harnessResume": { "lifecycle": "active", "resumable": true } } },
    })
}

fn source<'a>(
    info: &'a ThreadInfo,
    segments: &'a [Value],
    streaming: Option<&'a str>,
) -> ForkSource<'a> {
    ForkSource {
        parent: info,
        mode: None,
        segments,
        streaming_turn: streaming,
    }
}

#[test]
fn anchor_is_the_latest_finished_assistant_turn() {
    let segments = [
        seg(1, "user", "u1"),
        seg(2, "assistant", "a1"),
        seg(3, "user", "u2"),
        seg(4, "assistant", "a2"),
        seg(5, "assistant", "a2-run-1"),
    ];
    assert_eq!(
        last_finished_turn(&segments, None).as_deref(),
        Some("a2-run-1")
    );
    // 在跑的那一轮（连同插话续答 `-run-<n>`）跳过，分叉到它之前。
    assert_eq!(
        last_finished_turn(&segments, Some("a2")).as_deref(),
        Some("a1")
    );
    assert_eq!(
        last_finished_turn(&segments, Some("a2-run-1")).as_deref(),
        Some("a1")
    );
    assert_eq!(last_finished_turn(&segments[..1], None), None);
}

#[test]
fn run_suffix_only_strips_numbered_tails() {
    assert_eq!(stream_root("a2-run-3"), "a2");
    assert_eq!(stream_root("a2-run-x"), "a2-run-x");
    assert_eq!(stream_root("a2-run-"), "a2-run-");
    assert!(of_stream("a2-run-1", Some("a2")));
    assert!(!of_stream("a20", Some("a2")));
    assert!(!of_stream("a2", None));
}

#[test]
fn blockers_follow_the_sidebar_rules() {
    let segments = [seg(1, "user", "u1"), seg(2, "assistant", "a1")];
    let channel = parent("channel-x", None);
    assert_eq!(
        whole_anchor(&source(&channel, &segments, None), false),
        Err(ForkRefusal::Channel)
    );
    let info = parent("thread-a", None);
    let mut task = source(&info, &segments, None);
    task.mode = Some("task");
    assert_eq!(whole_anchor(&task, false), Err(ForkRefusal::Task));
    assert_eq!(
        whole_anchor(&source(&info, &segments[..1], None), false),
        Err(ForkRefusal::NoAnchor)
    );
    assert_eq!(
        whole_anchor(&source(&info, &segments, None), true),
        Err(ForkRefusal::WorktreeNeedsProject)
    );
    assert_eq!(
        blocker(&source(&info, &segments, Some("a1")), "a1"),
        Some(ForkRefusal::Streaming)
    );
    assert_eq!(
        whole_anchor(&source(&info, &segments, None), false),
        Ok("a1".to_owned())
    );
    let project = parent("thread-b", Some("ws-1"));
    assert_eq!(
        whole_anchor(&source(&project, &segments, None), true),
        Ok("a1".to_owned())
    );
}

#[test]
fn active_complex_task_blocks_only_inside_the_copied_range() {
    let inside = [active_plan_seg(1, "a0"), seg(2, "assistant", "a1")];
    let info = parent("thread-a", None);
    assert_eq!(
        whole_anchor(&source(&info, &inside, None), false),
        Err(ForkRefusal::ActivePlan)
    );
    let after = [seg(1, "assistant", "a1"), active_plan_seg(2, "a2")];
    assert_eq!(blocker(&source(&info, &after, None), "a1"), None);
}

#[test]
fn refusal_names_are_stable() {
    let all = [
        (ForkRefusal::Channel, "channel"),
        (ForkRefusal::Task, "task"),
        (ForkRefusal::Streaming, "streaming"),
        (ForkRefusal::ActivePlan, "activePlan"),
        (ForkRefusal::NoAnchor, "noAnchor"),
        (ForkRefusal::WorktreeNeedsProject, "worktreeNeedsProject"),
        (ForkRefusal::ScopeInheritFailed, "scopeInheritFailed"),
    ];
    for (refusal, name) in all {
        assert_eq!(refusal.name(), name);
        assert!(!refusal.message().is_empty());
    }
}
