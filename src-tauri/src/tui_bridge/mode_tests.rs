use serde_json::json;

use super::options::MAX_TODOS;
use super::*;
use crate::commands::agent::request::SendMessageRequest;

const ALL: [TurnMode; 5] = [
    TurnMode::Chat,
    TurnMode::Plan,
    TurnMode::AgentLite,
    TurnMode::AgentComplex,
    TurnMode::Task,
];

fn request_for(options: &TurnOptions) -> SendMessageRequest {
    let mut request = SendMessageRequest::default();
    options.apply(&mut request);
    request
}

#[test]
fn every_mode_round_trips_through_host_signature() {
    for mode in ALL {
        let options = parse_options(&json!({ "mode": mode.name() }), None).unwrap();
        let request = request_for(&options);
        // 宿主自己算的签名和这里声明的一致，签名再推回同一个模式。
        assert_eq!(request.canonical_mode_signature(), mode.signature());
        assert_eq!(request.mode_signature, mode.signature());
        assert_eq!(remembered(Some(mode.signature())), Remembered::Mode(mode));
        assert_eq!(mode_name(Some(mode.signature())), Some(mode.name()));
    }
}

#[test]
fn wire_fields_follow_desktop_mapping() {
    let complex = request_for(&parse_options(&json!({"mode": "agent_complex"}), None).unwrap());
    assert_eq!(complex.chat_mode.as_deref(), Some("agent"));
    assert_eq!(complex.harness, Some(true));
    let lite = request_for(&parse_options(&json!({"mode": "agent_lite"}), None).unwrap());
    assert_eq!(lite.chat_mode.as_deref(), Some("agent"));
    assert_eq!(lite.harness, Some(false));
    let chat = request_for(&parse_options(&json!({"mode": "chat"}), None).unwrap());
    assert_eq!(chat.chat_mode.as_deref(), Some("chat"));
    assert_eq!(chat.task_builder, None);
    let task = request_for(&parse_options(&json!({"mode": "task"}), None).unwrap());
    assert_eq!(task.chat_mode.as_deref(), Some("agent"));
    assert_eq!(task.harness, Some(false));
    assert_eq!(task.task_builder, Some(true));
}

#[test]
fn other_signatures_map_to_names() {
    assert_eq!(mode_name(Some("agent:task_builder")), Some(names::TASK));
    assert_eq!(mode_name(Some("agent:focus")), Some(names::FOCUS));
    assert_eq!(mode_name(Some("agent:team")), Some(names::TEAM));
    assert_eq!(mode_name(None), None);
    assert_eq!(mode_name(Some("chat_mode=agent;harness=0")), None);
}

#[test]
fn missing_mode_uses_remembered_then_default() {
    assert_eq!(resolve(None, Some("plan")).unwrap(), TurnMode::Plan);
    assert_eq!(
        resolve(None, Some("agent:complex")).unwrap(),
        TurnMode::AgentComplex
    );
    assert_eq!(resolve(None, None).unwrap(), TurnMode::DEFAULT);
    assert_eq!(resolve(None, Some("legacy")).unwrap(), TurnMode::AgentLite);
    // 参数优先于记下的。
    assert_eq!(resolve(Some("chat"), Some("plan")).unwrap(), TurnMode::Chat);
}

fn code_of(result: Result<TurnMode, BridgeError>) -> String {
    result.unwrap_err().code
}

#[test]
fn focus_is_rejected_and_team_needs_an_office() {
    assert_eq!(
        code_of(resolve(Some("focus"), None)),
        codes::MODE_UNSUPPORTED
    );
    assert_eq!(code_of(resolve(Some("team"), None)), not_office().code);
    assert_eq!(code_of(resolve(Some("turbo"), None)), codes::BAD_REQUEST);
}

#[test]
fn task_mode_is_sendable_and_switchable() {
    for name in ["task", "task_builder"] {
        assert_eq!(resolve(Some(name), None).unwrap(), TurnMode::Task);
    }
    assert_eq!(
        resolve(None, Some("agent:task_builder")).unwrap(),
        TurnMode::Task
    );
    assert_eq!(
        resolve(Some("agent_lite"), Some("agent:task_builder")).unwrap(),
        TurnMode::AgentLite
    );
}

#[test]
fn team_threads_stay_read_only_even_with_explicit_mode() {
    assert_eq!(
        code_of(resolve(Some("chat"), Some("agent:team"))),
        not_office().code
    );
}

#[test]
fn focus_thread_needs_explicit_mode() {
    let err = resolve(None, Some("agent:focus")).unwrap_err();
    assert_eq!(err.code, codes::MODE_UNSUPPORTED);
    assert_eq!(
        err.message,
        super::super::text::render(keys::FOCUS_THREAD_NEEDS_MODE, &[])
    );
    assert_eq!(
        resolve(Some("agent_lite"), Some("agent:focus")).unwrap(),
        TurnMode::AgentLite
    );
}

#[test]
fn harness_resume_requires_complex_and_forces_harness() {
    let bad = parse_options(&json!({"mode": "agent_lite", "harness_resume": true}), None);
    assert_eq!(bad.unwrap_err().code, codes::BAD_REQUEST);
    let params = json!({"mode": "agent_complex", "harness_resume": true,
        "harness_plan_id": "p1", "harness_revision": 3});
    let request = request_for(&parse_options(&params, None).unwrap());
    assert!(request.harness_resume);
    assert_eq!(request.harness, Some(true));
    assert_eq!(request.harness_plan_id, "p1");
    assert_eq!(request.harness_revision, 3);
    let not_bool = parse_options(&json!({"harness_resume": "yes"}), None);
    assert_eq!(not_bool.unwrap_err().code, codes::BAD_REQUEST);
}

#[test]
fn plan_context_and_display_text_pass_through() {
    let ctx = json!({"intent": "revise", "revise_of": "plan-1"});
    let params = json!({"mode": "plan", "plan_context": ctx, "display_text": "修订方案"});
    let options = parse_options(&params, None).unwrap();
    assert_eq!(options.shown("原文"), "修订方案");
    assert_eq!(request_for(&options).plan_context, Some(ctx));
    let plain = parse_options(&json!({}), None).unwrap();
    assert_eq!(plain.shown("原文"), "原文");
    assert!(request_for(&plain).plan_context.is_none());
    let blank = parse_options(&json!({"display_text": "  "}), None);
    assert_eq!(blank.unwrap_err().code, codes::BAD_REQUEST);
}

#[test]
fn todos_are_validated() {
    let ok = json!({"todos": [{"content": "a", "status": "in_progress"}]});
    let todos = request_for(&parse_options(&ok, None).unwrap())
        .todos
        .unwrap();
    assert_eq!(todos.len(), 1);
    assert_eq!(todos[0].status, "in_progress");
    let bad_status = json!({"todos": [{"content": "a", "status": "cancelled"}]});
    assert!(parse_options(&bad_status, None).is_err());
    let bad_shape = json!({"todos": "a"});
    assert!(parse_options(&bad_shape, None).is_err());
    let many: Vec<_> = (0..=MAX_TODOS)
        .map(|i| json!({"content": i.to_string(), "status": "pending"}))
        .collect();
    assert!(parse_options(&json!({ "todos": many }), None).is_err());
    assert!(request_for(&parse_options(&json!({}), None).unwrap())
        .todos
        .is_none());
}

// 办公室的两个错误码经登记点取（StablEdge Me 没有办公室），字面值钉在 `account_gate_tests`。
use crate::tui_bridge::account_gate::office_mode_conflict_error;

#[test]
fn office_turns_are_team_mode_with_empty_team_by_default() {
    let options = parse_office_options(&json!({})).unwrap();
    assert_eq!(options.mode, TurnMode::Team);
    let request = request_for(&options);
    // 同图形版没 @ 人时带空 team；宿主算出来的签名就是 agent:team。
    assert!(request.team.as_ref().unwrap().direct_member_ids.is_empty());
    assert_eq!(request.chat_mode.as_deref(), Some("agent"));
    assert_eq!(request.harness, Some(false));
    assert_eq!(
        request.canonical_mode_signature(),
        TurnMode::Team.signature()
    );
    assert_eq!(request.mode_signature, "agent:team");
    let named = parse_office_options(&json!({"mode": "team",
        "team": {"direct_member_ids": ["r1", "r2"]}}))
    .unwrap();
    assert_eq!(
        request_for(&named).team.unwrap().direct_member_ids,
        ["r1", "r2"]
    );
}

#[test]
fn office_turns_reject_other_modes_and_bad_team() {
    for name in ["chat", "plan", "agent_lite", "agent_complex", "turbo"] {
        let err = parse_office_options(&json!({ "mode": name })).unwrap_err();
        assert_eq!(err.code, office_mode_conflict_error().code);
    }
    let bad = parse_office_options(&json!({"team": {"direct_member_ids": "r1"}}));
    assert_eq!(bad.unwrap_err().code, codes::BAD_REQUEST);
    let resume = parse_office_options(&json!({"harness_resume": true}));
    assert_eq!(resume.unwrap_err().code, codes::BAD_REQUEST);
}

#[test]
fn team_param_outside_an_office_is_rejected() {
    let err = parse_options(&json!({"team": {"direct_member_ids": []}}), None).unwrap_err();
    assert_eq!(err.code, not_office().code);
    // 显式 null 当没带。
    assert!(parse_options(&json!({ "team": null }), None).is_ok());
    assert!(request_for(&parse_options(&json!({}), None).unwrap())
        .team
        .is_none());
}
