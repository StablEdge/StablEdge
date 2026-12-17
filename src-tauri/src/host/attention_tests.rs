use serde_json::{json, Value};

use super::*;

const STREAM: &str = "s1";
const THREAD: &str = "t1";

fn frame(kind: &str, extra: Value) -> Value {
    let mut frame = json!({ "type": kind, "stream_id": STREAM, "stream_thread_id": THREAD });
    if let (Value::Object(target), Value::Object(extra)) = (&mut frame, extra) {
        target.extend(extra);
    }
    frame
}

/// 喂一串帧，收下所有事件的 (kind, title_hint)。
fn outcomes(frames: &[Value]) -> Vec<(AttentionKind, Option<String>)> {
    let mut tracker = Tracker::default();
    frames
        .iter()
        .flat_map(|frame| tracker.observe_all(frame, None))
        .map(|event| (event.kind, event.title_hint))
        .collect()
}

fn completed(title: &str) -> Vec<(AttentionKind, Option<String>)> {
    vec![(AttentionKind::TurnCompleted, Some(title.to_owned()))]
}

#[test]
fn approval_carries_need_id_params_and_dedupe_key_once() {
    let mut tracker = Tracker::default();
    let approval = frame(
        "tool_permission_request",
        json!({ "approval_id": "p1", "tool_name": "shell_execute" }),
    );
    let event = tracker.observe(&approval).expect("approval");
    assert_eq!(event.kind, AttentionKind::ApprovalPending);
    assert_eq!(event.need_id.as_deref(), Some("a:p1"));
    assert_eq!(event.thread_id, THREAD);
    assert_eq!(event.stream_id, STREAM);
    assert_eq!(event.dedupe_key, "approval:p1");
    assert_eq!(event.title_hint, None);
    assert_eq!(
        event.body_params.get(PARAM_TOOL_NAME).map(String::as_str),
        Some("shell_execute")
    );
    assert!(tracker.observe(&approval).is_none(), "same need fires once");
}

#[test]
fn question_takes_the_first_question_text() {
    let mut tracker = Tracker::default();
    let single = frame(
        "ask_user_question",
        json!({ "question_id": "q9", "question": "保留吗？" }),
    );
    let event = tracker.observe(&single).expect("question");
    assert_eq!(event.kind, AttentionKind::QuestionPending);
    assert_eq!(event.need_id.as_deref(), Some("q:q9"));
    assert_eq!(event.dedupe_key, "question:q9");
    assert_eq!(event.body_params[PARAM_QUESTION], "保留吗？");

    let long = "长".repeat(PARAM_TEXT_MAX_CHARS + 10);
    let batch = frame(
        "ask_user_question",
        json!({ "question_id": "b1", "questions": [{ "id": "a", "question": long }] }),
    );
    let event = tracker.observe(&batch).expect("batch question");
    assert_eq!(
        event.body_params[PARAM_QUESTION].chars().count(),
        PARAM_TEXT_MAX_CHARS + 1
    );
}

#[test]
fn hitl_without_id_or_thread_is_ignored() {
    let mut tracker = Tracker::default();
    assert!(tracker
        .observe(&frame("tool_permission_request", json!({})))
        .is_none());
    let no_thread = json!({ "type": "done", "stream_id": "s2" });
    assert!(tracker.observe(&no_thread).is_none());
    assert!(tracker.observe(&json!({ "type": "done" })).is_none());
}

#[test]
fn done_titles_follow_the_turn_summary_rules() {
    assert_eq!(
        outcomes(&[frame("done", json!({}))]),
        completed(TITLE_TURN_REPLIED)
    );
    let todos = json!({ "todos": [{ "id": "a", "status": "completed" }] });
    assert_eq!(
        outcomes(&[frame("todo_update", todos), frame("done", json!({}))]),
        completed(TITLE_TURN_COMPLETED)
    );
    let open = json!({
        "todos": [{ "id": "a", "status": "completed" }, { "id": "b", "status": "pending" }],
    });
    assert_eq!(
        outcomes(&[frame("todo_update", open), frame("done", json!({}))]),
        completed(TITLE_TURN_REPLIED)
    );
    assert_eq!(
        outcomes(&[
            frame("todo_update", json!({ "todos": [] })),
            frame("done", json!({}))
        ]),
        completed(TITLE_TURN_REPLIED)
    );
    // 没有 `plan_id` 就不发方案提醒，轮次完成照旧「等你确认」。
    assert_eq!(
        outcomes(&[
            frame("await_user_confirm", json!({})),
            frame("done", json!({}))
        ]),
        completed(TITLE_TURN_PENDING)
    );
    // 发过方案提醒的一轮，结束时不再发「等你确认」。
    assert_eq!(
        outcomes(&[
            frame("await_user_confirm", json!({ "plan_id": "pl1" })),
            frame("done", json!({}))
        ]),
        vec![(
            AttentionKind::PlanConfirmPending,
            Some(TITLE_PLAN_PENDING.to_owned())
        )]
    );
    // 「等你确认」只看挂起方案确认的那一帧（同桌面通知），`plan_done` 不算。
    assert_eq!(
        outcomes(&[frame("plan_done", json!({})), frame("done", json!({}))]),
        completed(TITLE_TURN_REPLIED)
    );
    assert_eq!(
        outcomes(&[
            frame("await_user_confirm", json!({})),
            frame("plan_execute_started", json!({})),
            frame("done", json!({})),
        ]),
        completed(TITLE_TURN_REPLIED)
    );
}

#[test]
fn turn_dedupe_keys_follow_the_frontend() {
    let mut tracker = Tracker::default();
    let done = tracker.observe(&frame("done", json!({}))).expect("done");
    assert_eq!(done.dedupe_key, "t1:stream-done:s1");
    let mut tracker = Tracker::default();
    let failed = tracker.observe(&frame("error", json!({}))).expect("error");
    assert_eq!(failed.dedupe_key, "t1:stream-failed:s1");
}

#[test]
fn aborted_turn_is_silent_and_error_fires_failed_once() {
    assert!(outcomes(&[
        frame("done", json!({ "reason": "aborted" })),
        frame("done", json!({})),
    ])
    .is_empty());
    assert_eq!(
        outcomes(&[
            frame("error", json!({ "message": "boom" })),
            frame("done", json!({})),
            frame("tool_permission_request", json!({ "approval_id": "late" })),
        ]),
        vec![(AttentionKind::TurnFailed, None)]
    );
}

/// 用自己的流 id（标记是进程内的一份，别和其它用例的 `s1` 撞）。
fn end_of(stream_id: &str, kind: &str) -> Value {
    json!({ "type": kind, "stream_id": stream_id, "stream_thread_id": THREAD })
}

#[test]
fn scheduled_streams_end_silently_and_only_once() {
    for (stream, kind) in [("sched-done", "done"), ("sched-error", "error")] {
        mark_scheduled(stream);
        let mut tracker = Tracker::default();
        let need = json!({
            "type": "tool_permission_request", "stream_id": stream,
            "stream_thread_id": THREAD, "approval_id": format!("{stream}-p"),
        });
        assert!(
            tracker.observe(&need).is_some(),
            "needs still fire on scheduled runs"
        );
        assert!(tracker.observe(&end_of(stream, kind)).is_none(), "{kind}");
        // 标记用一次就删：同一条流 id 下一次（新的 Tracker）照常提醒。
        let mut fresh = Tracker::default();
        assert!(fresh.observe(&end_of(stream, kind)).is_some(), "{kind}");
    }
}

#[test]
fn schedule_marks_stay_bounded() {
    use super::super::attention_schedule::{Marks, SCHEDULED_STREAMS_MAX};
    let mut marks = Marks::new();
    marks.mark("first");
    marks.mark("first");
    assert_eq!(marks.count(), 1);
    for n in 0..(SCHEDULED_STREAMS_MAX * 2) {
        marks.mark(&format!("m{n}"));
    }
    assert!(marks.count() <= SCHEDULED_STREAMS_MAX);
    assert!(!marks.take("first"), "oldest mark ages out");
    let last = format!("m{}", SCHEDULED_STREAMS_MAX * 2 - 1);
    assert!(marks.take(&last));
    assert!(!marks.take(&last));
}

#[test]
fn schedule_titles_follow_the_run_status() {
    use super::super::attention_schedule::{
        TITLE_SCHEDULE_DONE, TITLE_SCHEDULE_FAILED, TITLE_SCHEDULE_NEEDS_YOU,
        TITLE_SCHEDULE_SKIPPED,
    };
    // 键名就是投递环 `host/delivery/attention_hook.rs` 用的 `PARAM_SCHEDULE_STATUS` / `PARAM_SCHEDULE_NAME`。
    assert_eq!(PARAM_SCHEDULE_STATUS, "status");
    assert_eq!(PARAM_SCHEDULE_NAME, "title");
    let cases = [
        (Some("succeeded"), TITLE_SCHEDULE_DONE),
        (Some("failed"), TITLE_SCHEDULE_FAILED),
        (Some("needs_attention"), TITLE_SCHEDULE_NEEDS_YOU),
        (Some("skipped"), TITLE_SCHEDULE_SKIPPED),
        (Some("weird"), TITLE_SCHEDULE_DONE),
        (None, TITLE_SCHEDULE_DONE),
    ];
    for (status, key) in cases {
        assert_eq!(schedule_title_key(status), key, "{status:?}");
    }
}

#[test]
fn tracked_streams_stay_bounded() {
    let mut tracker = Tracker::default();
    for n in 0..(TRACKED_STREAMS_MAX * 2) {
        let todo = json!({
            "type": "todo_update", "stream_id": format!("s{n}"), "stream_thread_id": THREAD,
            "todos": [],
        });
        let _ = tracker.observe(&todo);
        let done = json!({
            "type": "done", "stream_id": format!("d{n}"), "stream_thread_id": THREAD,
        });
        let _ = tracker.observe(&done);
    }
    assert!(tracker.turns.len() <= TRACKED_STREAMS_MAX);
    assert!(tracker.order.len() <= TRACKED_STREAMS_MAX);
    assert!(tracker.finished.len() <= TRACKED_STREAMS_MAX);
}
