use super::*;

#[test]
fn frames_round_trip_and_reject_oversize() {
    let frame = Frame::new("ping", serde_json::json!({}));
    assert_eq!(Frame::decode(&frame.encode()), Some(frame));
    let huge = format!(
        "{{\"type\":\"message.send\",\"body\":{{\"text\":\"{}\"}}}}",
        "x".repeat(MAX_INBOUND_FRAME_BYTES)
    );
    assert_eq!(Frame::decode(&huge), None);
}

#[test]
fn caps_need_an_explicit_secret_input_entry() {
    let hello = |body| Frame::new(types::AUTH_HELLO, body);
    let declared = hello(serde_json::json!({ "caps": ["other", CAP_SECRET_INPUT] }));
    assert!(Caps::of(&declared).secret_input);
    for body in [
        serde_json::json!({}),
        serde_json::json!({ "caps": "secret_input" }),
        serde_json::json!({ "caps": ["other"] }),
        serde_json::json!({ "caps": [true] }),
    ] {
        assert_eq!(Caps::of(&hello(body)), Caps::default());
    }
}

#[test]
fn acks_carry_the_request_id() {
    let ok = Frame::ack_ok("req-1", serde_json::json!({"conversation_id": "t1"}));
    assert_eq!(ok.body["ok"], true);
    assert_eq!(ok.body["re"], "req-1");
    assert_eq!(ok.body["conversation_id"], "t1");
    let err = Frame::ack_err("req-2", "forbidden", "no");
    assert_eq!(err.body["ok"], false);
    assert_eq!(err.body["code"], "forbidden");
    assert_eq!(err.body["re"], "req-2");
}

#[test]
fn oversize_acks_turn_into_frame_too_large() {
    let ok = Frame::ack_ok(
        "req-1",
        serde_json::json!({ "turns": ["x".repeat(70_000)] }),
    );
    let err = ok.too_large_ack().expect("ack fallback");
    assert!(err.encode().len() <= MAX_OUTBOUND_FRAME_BYTES);
    assert_eq!(err.body["ok"], false);
    assert_eq!(err.body["code"], ACK_FRAME_TOO_LARGE);
    assert_eq!(err.body["re"], "req-1");
    // 已经是这种回执、或不是回执：不再换，调用方照常丢弃。
    assert_eq!(err.too_large_ack(), None);
    assert_eq!(
        Frame::new("snapshot", serde_json::json!({})).too_large_ack(),
        None
    );
}

/// §6.24 / §6.25：新帧手机能发，`features` 里宣告。
#[test]
fn terminal_and_todo_create_frames_are_business_frames_and_announced() {
    for kind in [
        types::TERMINAL_READ,
        types::TERMINAL_WATCH,
        types::TERMINAL_UNWATCH,
        types::TERMINAL_WRITE,
        types::TERMINAL_KILL,
        types::TODO_FORM,
        types::TODO_CREATE,
    ] {
        assert!(BUSINESS_TYPES.contains(&kind), "{kind}");
    }
    // 下行帧手机不能发。
    assert!(!BUSINESS_TYPES.contains(&types::TERMINAL_OUTPUT));
    assert!(!BUSINESS_TYPES.contains(&types::RELAY_TICKET));
    let features = serde_json::to_value(FEATURES).expect("features");
    assert_eq!(features["terminal"], true);
    assert_eq!(features["todo_create"], true);
}
