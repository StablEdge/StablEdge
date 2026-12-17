use serde_json::json;

use super::*;

fn rendered(text: &RunText) -> Value {
    serde_json::to_value(text).expect("renders")
}

#[test]
fn quota_line_keeps_decimal_strings() {
    let reply = LlmReply {
        quota: Some(json!({"budget": "10.00", "used": "1.25", "remaining": "8.75"})),
        ..LlmReply::default()
    };
    let (level, text) = quota_text(&reply);
    assert_eq!(level, LOG_LEVEL_INFO);
    assert_eq!(
        rendered(&text),
        json!({"textKey": "hostRun.llmQuota", "params": {"used": "1.25", "remaining": "8.75", "budget": "10.00"}})
    );
}

#[test]
fn missing_quota_is_unknown_and_pending_accounting_warns() {
    let (level, text) = quota_text(&LlmReply::default());
    assert_eq!(level, LOG_LEVEL_INFO);
    assert_eq!(rendered(&text)["textKey"], "hostRun.llmQuotaUnknown");
    let pending = LlmReply {
        accounting_pending: true,
        ..LlmReply::default()
    };
    let (level, text) = quota_text(&pending);
    assert_eq!(level, LOG_LEVEL_WARN);
    assert_eq!(
        rendered(&text)["code"],
        TASK_ENGINE_LLM_ACCOUNTING_UNAVAILABLE
    );
}

#[test]
fn structured_output_parses_once_and_falls_back() {
    let parsed = settle(r#"{"a":1}"#.into(), Some("structured"));
    assert_eq!(parsed.get("structured"), Some(&json!({"a": 1})));
    assert_eq!(parsed.get("text"), Some(&json!(r#"{"a":1}"#)));
    let fallback = settle("not json".into(), Some("structured"));
    assert_eq!(fallback.get("structured"), Some(&json!("not json")));
    let plain = settle(r#"{"a":1}"#.into(), None);
    assert_eq!(plain.get("structured"), Some(&json!(r#"{"a":1}"#)));
}
