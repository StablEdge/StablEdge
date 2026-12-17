use super::*;
use serde_json::json;

#[test]
fn extra_fields_are_accepted() {
    let call: CallRequest = serde_json::from_value(json!({
        "call_id": "c", "name": "mcp__a__b", "arguments": {}, "thread_id": "t", "turn_id": "u",
        "unattended": {"mode": "full", "allowlist": ["mcp:a/b"]}, "approval": null,
        "request_id": "r1", "unattended_profile": "full", "allowlist_match": "tool",
        "future_field": 1
    }))
    .unwrap();
    assert_eq!(call.request_id.as_deref(), Some("r1"));
    assert_eq!(call.allowlist_match.as_deref(), Some("tool"));
    let _: SearchRequest = serde_json::from_value(json!({"query": "x", "thread_id": "t"})).unwrap();
    let _: DescribeRequest =
        serde_json::from_value(json!({"names": [], "thread_id": "t"})).unwrap();
    let cancel: CancelRequest = serde_json::from_value(
        json!({"call_id": "c", "request_id": "r", "thread_id": "t", "reason": "user_stop"}),
    )
    .unwrap();
    assert_eq!(cancel.call_id, "c");
    let progress: ProgressRequest = serde_json::from_value(json!({"call_id": "c"})).unwrap();
    assert_eq!((progress.call_id.as_str(), progress.after_seq), ("c", 0));
    let _: IndexRequest = serde_json::from_value(json!({"thread_id": "t", "x": 1})).unwrap();
}

#[test]
fn response_shapes() {
    let ok = serde_json::to_value(CallResponse::Ok {
        is_error: false,
        content: vec![
            ContentItem::Text { text: "hi".into() },
            ContentItem::ResourceLink {
                uri: "file:///x".into(),
                name: None,
            },
        ],
        structured: None,
        truncated: false,
        safety_auto_allowed: false,
        server_rule_allowed: false,
    })
    .unwrap();
    assert_eq!(ok["status"], "ok");
    assert!(ok.get("safety_auto_allowed").is_none());
    assert!(ok.get("server_rule_allowed").is_none());
    assert_eq!(ok["content"][0]["type"], "text");
    assert_eq!(ok["content"][1]["type"], "resource_link");
    assert!(ok.get("structured").is_none());
    let err = serde_json::to_value(CallResponse::Error {
        error_code: "LOCAL_MCP_CANCELLED".into(),
        message: "m".into(),
    })
    .unwrap();
    assert_eq!(err["status"], "error");
}

/// 安全档关自动放行时才带 `safety_auto_allowed: true`（前端工具卡据此标注）。
#[test]
fn safety_auto_allowed_is_serialized_only_when_true() {
    let ok = serde_json::to_value(CallResponse::Ok {
        is_error: false,
        content: vec![],
        structured: None,
        truncated: false,
        safety_auto_allowed: true,
        server_rule_allowed: false,
    })
    .unwrap();
    assert_eq!(ok["safety_auto_allowed"], true);
}

/// 服务器级「始终允许」放行时才带 `server_rule_allowed: true`（前端工具卡标「按服务器放行」）。
#[test]
fn server_rule_allowed_is_serialized_only_when_true() {
    let ok = serde_json::to_value(CallResponse::Ok {
        is_error: false,
        content: vec![],
        structured: None,
        truncated: false,
        safety_auto_allowed: false,
        server_rule_allowed: true,
    })
    .unwrap();
    assert_eq!(ok["server_rule_allowed"], true);
    assert!(ok.get("safety_auto_allowed").is_none());
}
