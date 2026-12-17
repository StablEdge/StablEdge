use serde_json::{json, Value};

use super::*;

#[test]
fn reply_line_carries_result_or_error() {
    let ok = reply_line(7, &Ok(json!({"a": 1})));
    let parsed: Value = serde_json::from_str(&ok).unwrap();
    assert_eq!(parsed["id"], 7);
    assert_eq!(parsed["result"]["a"], 1);

    let err = reply_line(8, &Err(BridgeError::new(codes::NO_MODEL, "x")));
    let parsed: Value = serde_json::from_str(&err).unwrap();
    assert_eq!(parsed["error"]["code"], codes::NO_MODEL);
    assert!(parsed.get("result").is_none());
    assert!(parsed["error"].get("retry_after_seconds").is_none());

    let throttled = BridgeError::new(codes::LOGIN_THROTTLED, "x").with_retry_after(27);
    let parsed: Value = serde_json::from_str(&reply_line(9, &Err(throttled))).unwrap();
    assert_eq!(parsed["error"]["retry_after_seconds"], 27);
}

#[test]
fn extra_error_fields_join_the_error_object_without_overriding_code() {
    let error = BridgeError::new(codes::PROTOCOL_TOO_OLD, "升级")
        .with_field("protocol_version", PROTOCOL_VERSION)
        .with_field("code", "伪造");
    let parsed: Value = serde_json::from_str(&reply_line(3, &Err(error))).unwrap();
    assert_eq!(parsed["error"]["code"], codes::PROTOCOL_TOO_OLD);
    assert_eq!(parsed["error"]["message"], "升级");
    assert_eq!(parsed["error"]["protocol_version"], PROTOCOL_VERSION);
}

#[test]
fn bridge_error_stays_small() {
    // clippy `result_large_err` 的线：不常用字段装箱在 `detail` 里。
    assert!(std::mem::size_of::<BridgeError>() <= 128);
}

#[test]
fn boxed_detail_is_flattened_into_the_error_object() {
    let mut error = BridgeError::new(codes::LOGIN_THROTTLED, "x")
        .with_retry_after(5)
        .with_field("protocol_version", 3);
    error.detail.message_key = Some("tui:k".to_owned());
    error.detail.params = vec![("n".to_owned(), "1".to_owned())];
    let parsed: Value = serde_json::from_str(&reply_line(4, &Err(error))).unwrap();
    assert_eq!(
        parsed["error"],
        json!({
            "protocol_version": 3,
            "code": codes::LOGIN_THROTTLED,
            "message": "x",
            "message_key": "tui:k",
            "params": {"n": "1"},
            "retry_after_seconds": 5,
        })
    );
}

#[test]
fn event_line_has_no_id() {
    let line = event_line(events::STREAM, json!({"type": "token"}));
    let parsed: Value = serde_json::from_str(&line).unwrap();
    assert!(parsed.get("id").is_none());
    assert_eq!(parsed["event"], events::STREAM);
}

#[test]
fn string_params_are_trimmed_and_blank_is_missing() {
    let params = json!({"a": "  x ", "b": "   "});
    assert_eq!(required_str(&params, "a").unwrap(), "x");
    assert!(required_str(&params, "b").is_err());
    assert_eq!(optional_str(&params, "b"), None);
    assert_eq!(optional_str(&params, "c"), None);
}

#[test]
fn request_tolerates_missing_params() {
    let request: Request = serde_json::from_str(r#"{"id":1,"method":"auth.status"}"#).unwrap();
    assert_eq!(request.method, methods::AUTH_STATUS);
    assert!(request.params.is_null());
}

#[test]
fn unknown_top_level_fields_like_jsonrpc_are_ignored() {
    // GUI 壳协议 v1 §2：JSON-RPC 库常带 `"jsonrpc": "2.0"`，宿主照常解析。
    let line = r#"{"jsonrpc":"2.0","id":4,"method":"turn.send","params":{"text":"hi"},"x":1}"#;
    let request: Request = serde_json::from_str(line).unwrap();
    assert_eq!(request.id, 4);
    assert_eq!(request.method, methods::TURN_SEND);
    assert_eq!(request.params["text"], "hi");
}

#[test]
fn attachment_limits_match_the_app_shell_protocol() {
    // 与 `docs/app-shell/app-shell-v1.source.json` 的 limits 一致（`check:app-shell` 两边核对），这里钉住数值。
    assert_eq!(attachments::MAX_IMAGE_ATTACHMENTS_PER_TURN, 10);
    assert_eq!(attachments::MAX_IMAGE_ATTACHMENT_BYTES, 20 * 1024 * 1024);
    assert_eq!(
        super::super::host_caps::APP_SHELL_CAPABILITY,
        "app_shell.v1"
    );
}
