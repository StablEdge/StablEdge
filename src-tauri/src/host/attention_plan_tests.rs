//! 方案确认提醒（齐7，`attention_plan.rs`）的用例，从 attention_tests.rs 拆出守行数基线。
//! 挂在 `attention` 下，直接用 `Tracker` 观察整条帧流。
use serde_json::{json, Value};

use super::super::attention_plan::{plan_dedupe_key, PARAM_TURN_ID};
use super::*;

const THREAD: &str = "t1";

/// 这个对话里某条流的一帧（流 id 各用例自取，别和别处撞）。
fn on(stream_id: &str, kind: &str, extra: Value) -> Value {
    let mut frame = json!({ "type": kind, "stream_id": stream_id, "stream_thread_id": THREAD });
    if let (Value::Object(target), Value::Object(extra)) = (&mut frame, extra) {
        target.extend(extra);
    }
    frame
}

fn confirm(stream_id: &str) -> Value {
    on(stream_id, "await_user_confirm", json!({ "plan_id": "pl1" }))
}

#[test]
fn plan_confirm_uses_the_turn_id_of_the_stream() {
    let mut tracker = Tracker::default();
    let events = tracker.observe_all(&confirm("p-s1"), Some("turn-9"));
    assert_eq!(events.len(), 1);
    let event = &events[0];
    assert_eq!(event.kind, AttentionKind::PlanConfirmPending);
    assert_eq!(event.dedupe_key, "plan:t1:turn-9");
    assert_eq!(event.dedupe_key, plan_dedupe_key(THREAD, "turn-9"));
    assert_eq!(event.need_id.as_deref(), Some("p:pl1"));
    assert_eq!(event.title_hint.as_deref(), Some(TITLE_PLAN_PENDING));
    assert_eq!(tracker.plans.turn_id(THREAD), Some("turn-9"));
    assert!(
        tracker
            .observe_all(&confirm("p-s1"), Some("turn-9"))
            .is_empty(),
        "same turn fires once"
    );
}

#[test]
fn plan_confirm_falls_back_to_the_stream_id() {
    let mut tracker = Tracker::default();
    let events = tracker.observe_all(&confirm("p-s2"), None);
    assert_eq!(events[0].dedupe_key, "plan:t1:p-s2");
    assert_eq!(tracker.plans.turn_id(THREAD), Some("p-s2"));
}

#[test]
fn plan_confirm_without_plan_id_is_not_sent() {
    let mut tracker = Tracker::default();
    let bare = on("p-s3", "await_user_confirm", json!({}));
    assert!(tracker.observe_all(&bare, Some("turn-9")).is_empty());
    assert_eq!(tracker.plans.len(), 0);
}

/// 撤回：开始执行、同一对话的新一轮、用户中止；去重键是被撤回的那条。
/// 「新一轮」按同一对话里出现别的流 id 的帧认：方案挂着时在同一对话里插一句（侧问）也会提前撤回，
/// 已知、接受，改进留到 0.4.7（协议直接带 turn_id 时一并评估）。
#[test]
fn plan_is_withdrawn_on_execute_new_turn_or_abort() {
    let resolved = |events: Vec<AttentionEvent>| -> Vec<(AttentionKind, String)> {
        events
            .into_iter()
            .map(|event| (event.kind, event.dedupe_key))
            .collect()
    };
    let withdrawn = |key: &str| vec![(AttentionKind::NeedResolved, key.to_owned())];

    let mut tracker = Tracker::default();
    tracker.observe_all(&confirm("w-s1"), Some("turn-a"));
    let events = tracker.observe_all(&on("w-s1", "plan_execute_started", json!({})), None);
    assert_eq!(events[0].need_id.as_deref(), Some("p:pl1"));
    assert_eq!(events[0].body_params[PARAM_TURN_ID], "turn-a");
    assert_eq!(resolved(events), withdrawn("plan:t1:turn-a"));
    assert_eq!(tracker.plans.len(), 0);

    let mut tracker = Tracker::default();
    tracker.observe_all(&confirm("w-s2"), Some("turn-b"));
    assert!(tracker
        .observe_all(&on("w-s2", "done", json!({})), None)
        .is_empty());
    let other_thread = json!({
        "type": "todo_update", "stream_id": "w-x", "stream_thread_id": "t2",
    });
    assert!(tracker.observe_all(&other_thread, None).is_empty());
    let next_turn = on("w-s3", "todo_update", json!({ "todos": [] }));
    assert_eq!(
        resolved(tracker.observe_all(&next_turn, None)),
        withdrawn("plan:t1:turn-b")
    );
    assert!(tracker.observe_all(&next_turn, None).is_empty());

    let mut tracker = Tracker::default();
    tracker.observe_all(&confirm("w-s4"), Some("turn-c"));
    let aborted = on("w-s4", "done", json!({ "reason": "aborted" }));
    assert_eq!(
        resolved(tracker.observe_all(&aborted, None)),
        withdrawn("plan:t1:turn-c")
    );
}

#[test]
fn turn_id_lookup_matches_the_stream() {
    use crate::state::{ActiveStreamStatus, ActiveStreamView};
    let view = |stream: &str, turn: &str| ActiveStreamView {
        thread_id: THREAD.into(),
        stream_id: stream.into(),
        assistant_turn_id: turn.into(),
        status: ActiveStreamStatus::Streaming,
    };
    let streams = [view("s-a", "turn-a"), view("s-b", "")];
    use super::super::attention_plan::turn_id_in;
    assert_eq!(turn_id_in(&streams, "s-a").as_deref(), Some("turn-a"));
    assert_eq!(
        turn_id_in(&streams, "s-b"),
        None,
        "empty turn id falls back"
    );
    assert_eq!(turn_id_in(&streams, "missing"), None);
}

#[test]
fn tracked_plans_stay_bounded() {
    use super::super::attention_plan::TRACKED_THREADS_MAX;
    let mut tracker = Tracker::default();
    for n in 0..(TRACKED_THREADS_MAX * 2) {
        let frame = json!({
            "type": "await_user_confirm", "stream_id": format!("b{n}"),
            "stream_thread_id": format!("bt{n}"), "plan_id": "p",
        });
        tracker.observe_all(&frame, None);
    }
    assert!(tracker.plans.len() <= TRACKED_THREADS_MAX);
}
