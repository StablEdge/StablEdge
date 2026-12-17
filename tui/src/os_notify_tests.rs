use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::{is_push, Pending, BELL_GAP};

fn todo(count: Option<&str>, delivered: bool) -> Value {
    let params = count.map_or_else(|| json!({}), |count| json!({ "count": count }));
    json!({
        "topic": "todo", "tag": "todo-new", "params": params,
        "category": "info", "quiet": false, "os_delivered": delivered,
    })
}

fn message(thread: &str) -> Value {
    json!({
        "topic": "message", "tag": format!("channel:{thread}"), "params": {},
        "category": "info", "quiet": false, "os_delivered": true,
    })
}

#[test]
fn only_notify_events_are_taken() {
    assert!(is_push("notify") && is_push("notify_retract"));
    assert!(!is_push("notifications_changed"));
}

#[test]
fn todos_add_the_batch_count_and_fall_back_to_one() {
    let mut pending = Pending::default();
    let now = Instant::now();
    pending.on_notify(&todo(Some("3"), true), None, now);
    // 隐私档 none 时参数被清空：按 1 件算。
    pending.on_notify(&todo(None, true), None, now);
    assert_eq!(pending.counts(), (4, 0));
    pending.clear_todos();
    assert_eq!(pending.counts(), (0, 0));
    assert!(pending.summary().is_none());
}

#[test]
fn messages_count_per_thread_and_skip_the_open_one() {
    let mut pending = Pending::default();
    let now = Instant::now();
    pending.on_notify(&message("a"), Some("cur"), now);
    pending.on_notify(&message("a"), Some("cur"), now);
    pending.on_notify(&message("b"), Some("cur"), now);
    pending.on_notify(&message("cur"), Some("cur"), now);
    assert_eq!(pending.counts(), (0, 3));
    pending.opened("a");
    assert_eq!(pending.counts(), (0, 1));
    pending.on_retract(&json!({ "tag": "channel:b" }));
    assert_eq!(pending.counts(), (0, 0));
}

#[test]
fn other_topics_ring_but_are_not_counted() {
    let mut pending = Pending::default();
    let frame =
        json!({ "topic": "action", "tag": "approval:1", "quiet": false, "os_delivered": false });
    assert!(pending.on_notify(&frame, None, Instant::now()));
    assert_eq!(pending.counts(), (0, 0));
}

#[test]
fn bell_only_when_the_popup_failed_and_not_quiet() {
    let mut pending = Pending::default();
    let start = Instant::now();
    assert!(
        !pending.on_notify(&todo(None, true), None, start),
        "系统通知弹出来了"
    );
    let mut quiet = todo(None, false);
    quiet["quiet"] = json!(true);
    assert!(!pending.on_notify(&quiet, None, start), "静默的只计数");
    assert!(pending.on_notify(&todo(None, false), None, start));
    assert!(!pending.on_notify(&todo(None, false), None, start + Duration::from_millis(200)));
    assert!(pending.on_notify(&todo(None, false), None, start + BELL_GAP));
    assert_eq!(pending.counts(), (5, 0));
}

#[test]
fn top_level_count_thread_id_and_silent_win() {
    let mut pending = Pending::default();
    let now = Instant::now();
    let mut batch = todo(Some("9"), false);
    batch["count"] = json!(2);
    batch["silent"] = json!(true);
    assert!(!pending.on_notify(&batch, None, now), "关了声音只计数");
    assert_eq!(pending.counts(), (2, 0));

    // 来信带 thread_id 时以它为准，tag 只当合并组。
    let inbound = json!({
        "topic": "message", "tag": "grp", "thread_id": "t1", "count": 1,
        "quiet": false, "silent": false, "os_delivered": true,
    });
    pending.on_notify(&inbound, Some("t1"), now);
    assert_eq!(pending.counts(), (2, 0), "正看着 t1");
    pending.on_notify(&inbound, Some("other"), now);
    assert_eq!(pending.counts(), (2, 1));
    pending.opened("t1");
    assert_eq!(pending.counts(), (2, 0));
}

#[test]
fn clear_drops_everything() {
    let mut pending = Pending::default();
    let now = Instant::now();
    pending.on_notify(&todo(Some("2"), true), None, now);
    pending.on_notify(&message("a"), None, now);
    assert!(pending.summary().is_some());
    pending.clear();
    assert_eq!(pending.counts(), (0, 0));
}
