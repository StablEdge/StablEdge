//! `task_builder_shell_policy` 的透传：没带就保持「未设置」，不由宿主补 always。
//!
//! 对话页「任务」档不带档位；宿主若补成 always，sidecar 会把它当成任务画布的「每条确认」，
//! 关掉安全确认照样弹卡、点「本轮都允许」也记不上账（2026-11-11 P0）。

use super::*;
use serde_json::{json, Value};

fn payload(body: Value) -> Value {
    let request: SendMessageRequest = serde_json::from_value(body).unwrap();
    serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap()
}

fn base() -> Value {
    json!({
        "message": "hi",
        "thread_id": "t",
        "stream_id": "s",
        "model_key": "gpt-real",
        "task_builder": true,
    })
}

#[test]
fn shell_policy_is_omitted_when_the_request_does_not_set_it() {
    let value = payload(base());
    assert!(value.get("task_builder_shell_policy").is_none());
}

#[test]
fn explicit_shell_policy_is_forwarded_verbatim() {
    for policy in ["auto", "once", "always"] {
        let mut body = base();
        body["task_builder_shell_policy"] = policy.into();
        assert_eq!(payload(body)["task_builder_shell_policy"], policy);
    }
}
