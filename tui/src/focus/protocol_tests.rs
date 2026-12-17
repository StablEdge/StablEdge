//! 专注协议解析和错误文案的单测。
//! 文案一律和 `t()` / `tf()` 的结果比，不写死某种语言。

use serde_json::{json, Value};

use super::tests::caps;
use super::text::{error_key, error_text, stopped_text, STOP_DISCONNECTED, STOP_REQUESTED};
use crate::i18n::{t, tf};
use crate::msg::RemoteError;
use crate::protocol::codes;
use crate::protocol::focus::{
    parse_terminals, FocusCaps, FocusStatus, PickOutcome, TurnStarted, DEFAULT_MAX_TARGETS,
    DEFAULT_MAX_TERMINALS, REASON_NO_DISPLAY, REASON_WEBVIEW_UNAVAILABLE,
};

#[test]
fn caps_parse_defaults_and_reasons() {
    assert_eq!(FocusCaps::parse(&Value::Null), None);
    assert_eq!(FocusCaps::parse(&json!(true)), None);
    let c = FocusCaps::parse(&json!({"terminals": true})).expect("对象");
    assert_eq!(c.max_terminals, DEFAULT_MAX_TERMINALS);
    assert_eq!(c.max_targets, DEFAULT_MAX_TARGETS);
    assert!(c.supported());
    assert_eq!(c.visual_reason(), Some(REASON_WEBVIEW_UNAVAILABLE));
    let c = FocusCaps::parse(
        &json!({"picker_window": true, "screens": {"available": false, "reason": "no_display"}}),
    )
    .expect("对象");
    assert!(!c.supported());
    assert_eq!(c.visual_reason(), Some(REASON_NO_DISPLAY));
    assert_eq!(caps(16, 8).visual_reason(), None);
}

#[test]
fn terminals_list_keeps_running_only() {
    let rows = parse_terminals(&json!([
        {"shell_id": "a", "label": "pwsh", "status": "running", "owner": "agent"},
        {"shell_id": "b", "status": "exited"},
        {"label": "no id"},
    ]));
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].owner, "agent");
}

#[test]
fn turn_started_and_pick_outcome_parse() {
    let t1 = TurnStarted::parse(
        &json!({"thread_id": "th", "turn_id": "u1", "images": 2, "terminals": ["a"]}),
    );
    assert_eq!(
        (t1.stream_id.as_str(), t1.images, t1.terminals),
        ("u1", 2, 1)
    );
    let t2 = TurnStarted::parse(&json!({"turn_id": "u1", "stream_id": "s1", "images": [1, 2, 3]}));
    assert_eq!((t2.stream_id.as_str(), t2.images), ("s1", 3));
    assert_eq!(
        PickOutcome::parse(&json!({"status": "cancelled"})),
        PickOutcome::Cancelled
    );
    assert_eq!(
        PickOutcome::parse(&json!({"status": "cancelled", "reason": "timeout"})),
        PickOutcome::TimedOut
    );
    let picked = PickOutcome::parse(&json!({"status": "ok", "targets": [
        {"key": "display:0", "target": {"kind": "display"}, "label": "D1"}], "regions": {}}));
    let PickOutcome::Picked { targets, .. } = picked else {
        panic!("应为已选");
    };
    assert_eq!(targets[0].kind(), "display");
}

#[test]
fn status_requirement_null_reads_as_empty() {
    let s = FocusStatus::parse(&json!({"thread_id": "th", "active": true, "requirement": null}))
        .expect("null 的工作要求也能解析");
    assert_eq!(s.requirement, "");
    let s = FocusStatus::parse(&json!({"active": false})).expect("缺字段取默认");
    assert_eq!(s.requirement, "");
}

#[test]
fn stopped_text_knows_runner_reasons_only() {
    assert_eq!(
        stopped_text(STOP_REQUESTED),
        t("tui:focus.stopped.requested")
    );
    assert_eq!(
        stopped_text(STOP_DISCONNECTED),
        t("tui:focus.stopped.disconnected")
    );
    for other in ["", "targets_gone", "whatever"] {
        assert_eq!(stopped_text(other), t("tui:focus.stopped.other"));
    }
}

#[test]
fn error_text_prefers_message_key_then_code() {
    assert_eq!(
        error_key(codes::FOCUS_NOT_ACTIVE),
        Some("tui:focus.error.notActive")
    );
    assert_eq!(
        error_key(codes::FOCUS_ACTIVE),
        Some("tui:focus.error.threadActive")
    );
    assert_eq!(error_key("OTHER"), None);
    let keyed = RemoteError {
        code: codes::FOCUS_LIMIT.into(),
        message: "host text".into(),
        message_key: Some("tui:focus.notice.terminalLimit".into()),
        params: vec![("max".into(), "4".into())],
        ..RemoteError::default()
    };
    assert_eq!(
        error_text(&keyed),
        tf("tui:focus.notice.terminalLimit", &[("max", "4")])
    );
    let coded = RemoteError {
        code: codes::FOCUS_LIMIT.into(),
        message: "host text".into(),
        ..RemoteError::default()
    };
    assert_eq!(error_text(&coded), t("tui:focus.error.limit"));
    let plain = RemoteError {
        code: "X".into(),
        message: "host text".into(),
        ..RemoteError::default()
    };
    assert_eq!(error_text(&plain), "host text");
}

#[test]
fn bridge_reply_carries_message_key_and_params() {
    let reply = json!({"id": 7, "error": {"code": "C", "message": "m",
        "message_key": "tui:focus.pick.busy", "params": {"minutes": 10, "name": "x"}}});
    let (id, result) = crate::bridge::parse_reply(&reply).expect("应答");
    assert_eq!(id, 7);
    let error = result.expect_err("错误应答");
    assert_eq!(error.message_key.as_deref(), Some("tui:focus.pick.busy"));
    assert!(error
        .params
        .contains(&("minutes".to_owned(), "10".to_owned())));
    assert!(error.params.contains(&("name".to_owned(), "x".to_owned())));
}
