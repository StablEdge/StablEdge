use serde_json::json;

use super::*;
use crate::tui_bridge::protocol::codes;

const FOCUS_SIGNATURE: &str = "agent:focus";

#[test]
fn focusing_thread_sends_without_mode_and_replies_focus() {
    let params = json!({ "thread_id": "t1", "text": "go on" });
    let plan = SendPlan::decide(true, &params, Some(FOCUS_SIGNATURE)).unwrap();
    assert!(matches!(plan, SendPlan::Focus));
    assert_eq!(plan.inbound("go on"), None);
    // 专注这一支不动模式字段，focus head 另由 apply_manual_focus 填。
    let mut request = SendMessageRequest::default();
    plan.apply(&mut request);
    assert_eq!(request.chat_mode, None);
    assert!(request.mode_signature.is_empty());
    let reply = reply("s1", "t1", "m1", None, &plan);
    assert_eq!(reply["mode"], names::FOCUS);
    assert_eq!(reply["stream_id"], "s1");
    assert!(reply.get("effort").is_none());
}

#[test]
fn focusing_thread_skips_mode_validation() {
    // 专注中带了终端发不了的 mode、坏的附带参数，也照样按专注发。
    let params = json!({ "mode": "focus", "harness_resume": "yes", "todos": 3 });
    let plan = SendPlan::decide(true, &params, None).unwrap();
    assert_eq!(plan.name(), names::FOCUS);
}

#[test]
fn idle_focus_thread_without_mode_is_rejected() {
    let params = json!({ "thread_id": "t1", "text": "hi" });
    let err = SendPlan::decide(false, &params, Some(FOCUS_SIGNATURE)).unwrap_err();
    assert_eq!(err.code, codes::MODE_UNSUPPORTED);
}

#[test]
fn idle_thread_follows_mode_rules() {
    let params = json!({ "mode": "chat", "display_text": "shown" });
    let plan = SendPlan::decide(false, &params, Some(FOCUS_SIGNATURE)).unwrap();
    assert_eq!(plan.name(), names::CHAT);
    assert_eq!(plan.inbound("sent"), Some("shown"));
    let mut request = SendMessageRequest::default();
    plan.apply(&mut request);
    assert_eq!(request.chat_mode.as_deref(), Some("chat"));
    let reply = reply("s1", "t1", "m1", Some("high".into()), &plan);
    assert_eq!(reply["mode"], names::CHAT);
    assert_eq!(reply["effort"], "high");
}
