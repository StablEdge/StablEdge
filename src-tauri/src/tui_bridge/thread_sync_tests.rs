use serde_json::json;

use super::*;

#[test]
fn first_push_opens_the_window_and_later_pushes_merge() {
    let mut pending = Pending::default();
    assert!(pending.push("thread-a", kinds::MESSAGES));
    assert!(!pending.push("thread-a", kinds::MESSAGES));
    assert!(!pending.push("thread-a", kinds::MODEL));
    assert_eq!(
        pending.take("thread-a"),
        Some(vec![kinds::MESSAGES, kinds::MODEL])
    );
    assert_eq!(pending.take("thread-a"), None);
    // 关窗之后再来的改动重新开窗。
    assert!(pending.push("thread-a", kinds::TITLE));
}

#[test]
fn threads_debounce_independently() {
    let mut pending = Pending::default();
    assert!(pending.push("thread-a", kinds::MESSAGES));
    assert!(pending.push("thread-b", kinds::MESSAGES));
    assert!(pending.push("", kinds::CREATED));
    assert_eq!(pending.take("thread-b"), Some(vec![kinds::MESSAGES]));
    assert_eq!(pending.take(""), Some(vec![kinds::CREATED]));
    assert_eq!(pending.take("thread-a"), Some(vec![kinds::MESSAGES]));
}

#[test]
fn turn_start_and_end_keep_only_the_latest() {
    let mut kinds_seen = vec![kinds::TURN_STARTED, kinds::MESSAGES];
    merge_kind(&mut kinds_seen, kinds::TURN_ENDED);
    assert_eq!(kinds_seen, vec![kinds::MESSAGES, kinds::TURN_ENDED]);
    merge_kind(&mut kinds_seen, kinds::TURN_STARTED);
    assert_eq!(kinds_seen, vec![kinds::MESSAGES, kinds::TURN_STARTED]);
    merge_kind(&mut kinds_seen, kinds::TURN_STARTED);
    assert_eq!(kinds_seen, vec![kinds::MESSAGES, kinds::TURN_STARTED]);
}

#[test]
fn payload_carries_id_and_kinds_but_no_body() {
    let data = payload("thread-a", &[kinds::CREATED, kinds::MESSAGES]);
    assert_eq!(
        data,
        json!({"thread_id": "thread-a", "kinds": ["created", "messages"]})
    );
    let bare = payload("", &[kinds::CREATED]);
    assert!(bare.get("thread_id").is_none());
}

#[test]
fn channel_events_map_busy_to_turn_kinds() {
    assert_eq!(
        channel_kinds(&json!({"thread_id": "t", "busy": true})),
        &[kinds::TURN_STARTED]
    );
    assert_eq!(
        channel_kinds(&json!({"thread_id": "t", "busy": false})),
        &[kinds::TURN_ENDED, kinds::MESSAGES]
    );
    assert_eq!(
        channel_kinds(&json!({"thread_id": "t"})),
        &[kinds::MESSAGES]
    );
}

#[test]
fn retitled_sidebar_refresh_adds_no_terminal_kinds() {
    // 宿主侧改名：终端只收主体那一次 `title`，给图形版侧栏的刷新不再转成类别。
    for busy in [true, false] {
        let payload = json!({"thread_id": "t", "busy": busy, RETITLED_FIELD: true});
        assert!(channel_kinds(&payload).is_empty());
    }
}

#[test]
fn auto_and_blank_models_are_not_remembered() {
    assert_eq!(real_model(Some("gpt-x")), Some("gpt-x"));
    assert_eq!(real_model(Some(" AUTO ")), None);
    assert_eq!(real_model(Some("  ")), None);
    assert_eq!(real_model(None), None);
}
