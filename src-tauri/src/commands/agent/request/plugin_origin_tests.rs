//! `plugin_origin`（Q459 契约 §6）在请求层：原样转给 sidecar、没带时不下发；带了时逐项判出
//! 不合格的字段（含 11-13 补充的 unattended、team、resume、harness_resume、compact_only、
//! system_origin；审查补的 plan_context、unattended_profile、allowed_tools、schedule_run_id），
//! 以及审计用的 `summon` 名称清单与 `has_capture` 推断。

use serde_json::{json, Value};

use super::plugin_refs::ineligible;
use super::*;

const PAYLOAD_KEY: &str = "plugin_origin";

fn origin_json() -> Value {
    json!({
        "plugin_id": "com.example.plugin",
        "instance_id": "instance-1",
        "run_id": "run-1",
        "surface_kind": "workspace"
    })
}

fn base() -> Value {
    json!({
        "message": "hi",
        "thread_id": "t",
        "stream_id": "s",
        "model_key": "gpt-real",
        "plugin_origin": origin_json()
    })
}

fn parse(body: Value) -> SendMessageRequest {
    serde_json::from_value(body).expect("request")
}

/// 合格请求上再加一个字段。
fn with_field(key: &str, value: Value) -> SendMessageRequest {
    let mut body = base();
    body[key] = value;
    parse(body)
}

fn violation_with(key: &str, value: Value) -> Option<&'static str> {
    with_field(key, value).plugin_origin_violation()
}

fn payload(request: &SendMessageRequest) -> Value {
    let sidecar = request.sidecar_payload("quota".into()).expect("payload");
    serde_json::to_value(sidecar).expect("json")
}

#[test]
fn plugin_origin_is_forwarded_as_is() {
    let request = parse(base());
    assert_eq!(payload(&request)[PAYLOAD_KEY], origin_json());
}

#[test]
fn plugin_origin_is_absent_when_not_sent() {
    let mut body = base();
    body.as_object_mut().expect("object").remove(PAYLOAD_KEY);
    let request = parse(body);
    assert!(request.plugin_origin.is_none());
    assert!(payload(&request).get(PAYLOAD_KEY).is_none());
}

#[test]
fn a_plain_lite_turn_is_eligible() {
    assert_eq!(parse(base()).plugin_origin_violation(), None);
    let explicit_agent = violation_with("chat_mode", json!("agent"));
    assert_eq!(explicit_agent, None);
    let falsy = violation_with("unattended", json!(false));
    assert_eq!(falsy, None);
}

#[test]
fn system_origin_is_rejected() {
    let found = violation_with("system_origin", json!("subagent_results"));
    assert_eq!(found, Some(ineligible::SYSTEM_ORIGIN));
}

#[test]
fn unattended_is_rejected() {
    let found = violation_with("unattended", json!(true));
    assert_eq!(found, Some(ineligible::UNATTENDED));
}

/// 插件不能替用户确认方案。
#[test]
fn a_confirmed_plan_context_is_rejected() {
    let plan = json!({ "plan_id": "p1", "todos": [{ "id": "t1", "content": "step" }] });
    let found = violation_with("plan_context", plan);
    assert_eq!(found, Some(ineligible::PLAN_CONTEXT));
}

/// JSON `null` 等于没带方案，仍合格。
#[test]
fn a_null_plan_context_is_still_eligible() {
    let found = violation_with("plan_context", Value::Null);
    assert_eq!(found, None);
}

/// 有值就拒，空对象也拒（与 sidecar 对插件来源轮的口径一致）。
#[test]
fn an_empty_object_plan_context_is_rejected() {
    let found = violation_with("plan_context", json!({}));
    assert_eq!(found, Some(ineligible::PLAN_CONTEXT));
}

#[test]
fn unattended_profile_is_rejected() {
    let found = violation_with("unattended_profile", json!("full"));
    assert_eq!(found, Some(ineligible::UNATTENDED_PROFILE));
}

#[test]
fn non_empty_allowed_tools_are_rejected() {
    let found = violation_with("allowed_tools", json!(["write_file"]));
    assert_eq!(found, Some(ineligible::ALLOWED_TOOLS));
}

#[test]
fn empty_allowed_tools_are_still_eligible() {
    let found = violation_with("allowed_tools", json!([]));
    assert_eq!(found, None);
}

#[test]
fn schedule_run_id_is_rejected() {
    let found = violation_with("schedule_run_id", json!("tsr_1"));
    assert_eq!(found, Some(ineligible::SCHEDULE_RUN_ID));
}

#[test]
fn a_team_turn_is_rejected() {
    let found = violation_with("team", json!({ "direct_member_ids": [] }));
    assert_eq!(found, Some(ineligible::TEAM));
}

#[test]
fn resume_is_rejected() {
    let found = violation_with("resume", json!(true));
    assert_eq!(found, Some(ineligible::RESUME));
}

#[test]
fn harness_resume_is_rejected() {
    let found = violation_with("harness_resume", json!(true));
    assert_eq!(found, Some(ineligible::HARNESS_RESUME));
}

#[test]
fn compact_only_is_rejected() {
    let found = violation_with("compact_only", json!(true));
    assert_eq!(found, Some(ineligible::COMPACT_ONLY));
}

#[test]
fn a_task_builder_turn_is_rejected() {
    let found = violation_with("task_builder", json!(true));
    assert_eq!(found, Some(ineligible::TASK_BUILDER));
}

#[test]
fn a_focus_turn_is_rejected() {
    let found = violation_with("focus", json!({}));
    assert_eq!(found, Some(ineligible::FOCUS));
}

#[test]
fn a_harness_turn_is_rejected() {
    let found = violation_with("harness", json!(true));
    assert_eq!(found, Some(ineligible::HARNESS));
}

/// chat / plan 模式签名也看得出；空串和未知值签名看不出（会落到 `agent:lite`），只能逐项判。
#[test]
fn any_chat_mode_other_than_agent_is_rejected() {
    for mode in ["chat", "plan", "", "unknown"] {
        let found = violation_with("chat_mode", json!(mode));
        assert_eq!(found, Some(ineligible::CHAT_MODE), "{mode:?}");
    }
}

#[test]
fn summon_lists_only_the_named_skills_and_capabilities() {
    assert_eq!(parse(base()).plugin_run_summon(), None);
    let mut body = base();
    body["explicit_skills"] = json!(["draw"]);
    body["explicit_capabilities"] = json!([{ "kind": "mcp_tool", "target": "mcp__a__b" }]);
    let summon = parse(body).plugin_run_summon().expect("summon");
    let names: Value = serde_json::from_str(&summon).expect("json");
    let expected = json!({
        "skills": ["draw"],
        "capabilities": [{ "kind": "mcp_tool", "target": "mcp__a__b" }]
    });
    assert_eq!(names, expected);
}

#[test]
fn has_capture_follows_non_empty_image_attachments() {
    assert!(!parse(base()).plugin_run_has_capture());
    let empty = with_field("image_attachments", json!([]));
    assert!(!empty.plugin_run_has_capture());
    let one = with_field("image_attachments", json!([{ "name": "a.png" }]));
    assert!(one.plugin_run_has_capture());
}
