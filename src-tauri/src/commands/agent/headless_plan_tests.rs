//! 无窗口方案落段的对照测试：期望形状照前端流处理器（`streamPlan.ts` / `streamMisc.ts` /
//! `streamHarness.ts` / `streamPlanSettle.ts`）写下的段手写。

use serde_json::{json, Value};

use super::settle::HANDOFF_FROM;
use super::*;
use crate::commands::storage::plan_segments::status_of;

fn plan(id: &str) -> Value {
    json!({
        "plan_id": id,
        "title": "Ship",
        "summary": "Do it",
        "status": status::AWAITING_CONFIRMATION,
        "todos": [{"id": "t1", "content": "one", "status": "pending"}],
        "open_questions": ["Q1"],
    })
}

fn feed(transcript: &mut TurnTranscript, frames: &[Value]) {
    for frame in frames {
        assert!(
            absorb(transcript, frame),
            "plan frame not absorbed: {frame}"
        );
    }
}

fn only_plan(transcript: &TurnTranscript, index: usize) -> &Value {
    segment_plan(&transcript.segments()[index]).expect("plan segment")
}

#[test]
fn plan_done_appends_frontend_shaped_segment() {
    let mut transcript = TurnTranscript::default();
    feed(
        &mut transcript,
        &[json!({"type": "plan_done", "plan": plan("p1")})],
    );
    let segment = &transcript.segments()[0];
    assert_eq!(segment.seg_type, SEG_PLAN);
    assert_eq!(segment.role, "assistant");
    assert_eq!(segment.content, history_text(&plan("p1")));
    assert_eq!(segment.metadata, Some(json!({ "plan": plan("p1") })));
    assert!(transcript.should_flush());
}

#[test]
fn non_plan_frames_are_left_to_the_caller() {
    let mut transcript = TurnTranscript::default();
    for kind in ["token", "await_user_confirm", "done", "status"] {
        assert!(!absorb(&mut transcript, &json!({"type": kind})));
    }
    assert!(transcript.is_empty());
}

#[test]
fn malformed_plan_frames_are_swallowed_without_segments() {
    let mut transcript = TurnTranscript::default();
    feed(
        &mut transcript,
        &[
            json!({"type": "plan_done"}),
            json!({"type": "plan_execute_started", "plan": "x"}),
            json!({"type": "todo_update", "todos": {}}),
            json!({"type": "harness_summary", "summary": "  "}),
        ],
    );
    assert!(transcript.is_empty());
}

#[test]
fn execute_started_appends_executing_copy_with_execution_id() {
    let mut transcript = TurnTranscript::default();
    feed(
        &mut transcript,
        &[json!({"type": "plan_execute_started", "plan": plan("p1")})],
    );
    let segment = &transcript.segments()[0];
    let expected = with_status(&plan("p1"), status::EXECUTING);
    assert_eq!(segment.content, history_text(&expected));
    assert_eq!(
        segment.metadata,
        Some(json!({ "plan": expected, "planExecutionId": "p1" }))
    );
}

#[test]
fn todo_delta_merges_by_id_or_appends() {
    let mut transcript = TurnTranscript::default();
    feed(
        &mut transcript,
        &[
            json!({"type": "plan_done", "plan": plan("p1")}),
            json!({"type": "todo_delta", "plan_id": "p1", "todo": {"id": "t1", "status": "completed"}}),
            json!({"type": "todo_delta", "todo": {"id": "t2", "content": "two", "status": "pending"}}),
            json!({"type": "todo_delta", "plan_id": "other", "todo": {"id": "t3"}}),
        ],
    );
    let todos = &only_plan(&transcript, 0)["todos"];
    assert_eq!(
        todos,
        &json!([
            {"id": "t1", "content": "one", "status": "completed"},
            {"id": "t2", "content": "two", "status": "pending"},
        ])
    );
    assert!(transcript.segments()[0]
        .content
        .contains("- [completed] one"));
}

#[test]
fn todo_update_keeps_one_list_segment_per_turn() {
    let mut transcript = TurnTranscript::default();
    feed(
        &mut transcript,
        &[
            json!({"type": "todo_update", "todos": [{"id": "a"}]}),
            json!({"type": "todo_update", "todos": [{"id": "a"}, {"id": "b"}]}),
        ],
    );
    assert_eq!(transcript.segments().len(), 1);
    let segment = &transcript.segments()[0];
    assert_eq!(segment.seg_type, SEG_TODO_LIST);
    assert_eq!(segment.content, "");
    assert_eq!(
        segment.metadata,
        Some(json!({"todos": [{"id": "a"}, {"id": "b"}]}))
    );
}

#[test]
fn harness_summary_upserts_by_plan_id_with_fallback() {
    let mut transcript = TurnTranscript::default();
    feed(
        &mut transcript,
        &[
            json!({"type": "harness_summary", "summary": "first", "plan_id": "p1"}),
            json!({"type": "harness_summary", "summary": "final", "plan_id": "p1"}),
            json!({"type": "harness_summary", "summary": "loose"}),
        ],
    );
    let segments = transcript.segments();
    assert_eq!(segments.len(), 2);
    assert_eq!(segments[0].seg_type, SEG_HARNESS_SUMMARY);
    assert_eq!(segments[0].content, "final");
    assert_eq!(segments[0].metadata, Some(json!({"planId": "p1"})));
    assert_eq!(segments[1].metadata, Some(json!({"planId": "plan"})));
}

#[test]
fn revised_plan_supersedes_old_card_in_turn_and_across_turns() {
    let mut transcript = TurnTranscript::default();
    let mut revised = plan("p2");
    revised["supersedes"] = json!("p1");
    feed(
        &mut transcript,
        &[
            json!({"type": "plan_done", "plan": plan("p1")}),
            json!({"type": "plan_done", "plan": revised, "supersedes": "p1"}),
        ],
    );
    assert_eq!(status_of(only_plan(&transcript, 0)), status::SUPERSEDED);
    assert_eq!(
        status_of(only_plan(&transcript, 1)),
        status::AWAITING_CONFIRMATION
    );
    let marks = cross_turn_marks(transcript.segments(), false);
    assert_eq!(marks, vec![superseded("p1")]);
}

#[test]
fn settle_hands_off_on_success_and_reverts_on_failure() {
    for (succeeded, expected) in [
        (true, status::HANDED_OFF),
        (false, status::AWAITING_CONFIRMATION),
    ] {
        let mut transcript = TurnTranscript::default();
        feed(
            &mut transcript,
            &[json!({"type": "plan_execute_started", "plan": plan("p1")})],
        );
        settle(&mut transcript, succeeded);
        let settled = only_plan(&transcript, 0);
        assert_eq!(status_of(settled), expected);
        assert_eq!(transcript.segments()[0].content, history_text(settled));
        assert_eq!(
            transcript.segments()[0].metadata.as_ref().unwrap()["planExecutionId"],
            json!("p1")
        );
    }
}

#[test]
fn settle_leaves_harness_plans_to_checkpoints() {
    let mut harness = plan("p1");
    harness["harnessResume"] = json!({"checkpoint": 2});
    let mut transcript = TurnTranscript::default();
    feed(
        &mut transcript,
        &[json!({"type": "plan_execute_started", "plan": harness})],
    );
    settle(&mut transcript, true);
    assert_eq!(status_of(only_plan(&transcript, 0)), status::EXECUTING);
}

#[test]
fn hand_off_mark_only_after_successful_execution() {
    let mut transcript = TurnTranscript::default();
    feed(
        &mut transcript,
        &[json!({"type": "plan_execute_started", "plan": plan("p1")})],
    );
    assert!(cross_turn_marks(transcript.segments(), false).is_empty());
    assert_eq!(
        cross_turn_marks(transcript.segments(), true),
        vec![PlanMark {
            plan_id: "p1".to_owned(),
            to: status::HANDED_OFF,
            from: HANDOFF_FROM,
        }]
    );
}

#[test]
fn aborted_done_is_recognised() {
    assert!(aborted_done(&json!({"type": "done", "reason": "aborted"})));
    assert!(!aborted_done(&json!({"type": "done"})));
    assert!(!aborted_done(
        &json!({"type": "error", "reason": "aborted"})
    ));
}
