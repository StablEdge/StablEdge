//! 手机新建待办（§6.25）：入参核对、档位、负责人三种、验收人、限流、错误映射。
use std::time::Instant;

use serde_json::{json, Value};

use super::super::todo_create_args::{parse, ColleaguePick};
use super::*;

const ALLOWED: &[Tier] = &[Tier::ReadOnly, Tier::LocalEdit, Tier::Commit];

fn body(extra: Value) -> Value {
    let mut base = json!({ "title": "整理 Q4 复盘", "assignee": { "kind": "self" } });
    for (key, value) in extra.as_object().expect("object") {
        base[key] = value.clone();
    }
    base
}

fn parse_ok(extra: Value) -> args::CreateArgs {
    parse(&body(extra), ALLOWED, SELF_DISPATCH_DEFAULT_TIER).expect("parsed")
}

fn parse_code(extra: Value) -> &'static str {
    parse(&body(extra), ALLOWED, SELF_DISPATCH_DEFAULT_TIER)
        .unwrap_err()
        .code
}

#[test]
fn self_todo_takes_defaults() {
    let args = parse_ok(json!({}));
    let input = &args.input;
    assert_eq!(input.title, "整理 Q4 复盘");
    assert_eq!((input.priority, input.due_at), (0, None));
    assert_eq!(input.assignee_kind, AssigneeKind::SelfUser);
    assert_eq!(input.reviewer_kind, Some(ReviewerKind::Human));
    assert_eq!(input.max_tier, Some(SELF_DISPATCH_DEFAULT_TIER));
    assert!(!input.merge_on_accept && input.links.is_empty() && input.sync_routes.is_empty());
    assert_eq!(input.source, None, "host records None as manual");
    assert!(args.colleague.is_none());
}

#[test]
fn title_must_be_present_and_within_limit() {
    assert_eq!(parse_code(json!({ "title": "  " })), code::BAD_REQUEST);
    let long = "字".repeat(TITLE_MAX_CHARS + 1);
    assert_eq!(parse_code(json!({ "title": long })), code::BAD_REQUEST);
    let exact = "字".repeat(TITLE_MAX_CHARS);
    assert_eq!(
        parse_ok(json!({ "title": exact }))
            .input
            .title
            .chars()
            .count(),
        TITLE_MAX_CHARS
    );
    let long = "a".repeat(DESCRIPTION_MAX_CHARS + 1);
    assert_eq!(
        parse_code(json!({ "description": long })),
        code::BAD_REQUEST
    );
}

#[test]
fn fields_are_type_and_range_checked() {
    assert_eq!(parse_code(json!({ "priority": 4 })), code::BAD_REQUEST);
    assert_eq!(parse_code(json!({ "priority": "2" })), code::BAD_REQUEST);
    assert_eq!(parse_code(json!({ "due_at": 0 })), code::BAD_REQUEST);
    assert_eq!(
        parse_code(json!({ "due_at": 4_102_444_800_000_i64 })),
        code::BAD_REQUEST
    );
    assert_eq!(
        parse_ok(json!({ "due_at": 1_765_209_600_000_i64 }))
            .input
            .due_at,
        Some(1_765_209_600_000)
    );
    assert_eq!(parse_code(json!({ "type": "party" })), code::BAD_REQUEST);
    assert_eq!(
        parse_ok(json!({ "type": "code" })).input.issue_type,
        Some(IssueType::Code)
    );
}

#[test]
fn tier_outside_the_phone_list_is_rejected() {
    assert_eq!(parse_code(json!({ "max_tier": "push_pr" })), code::REJECTED);
    assert_eq!(
        parse_code(json!({ "max_tier": "rocket" })),
        code::BAD_REQUEST
    );
    assert_eq!(
        parse_ok(json!({ "max_tier": "read_only" })).input.max_tier,
        Some(Tier::ReadOnly)
    );
    // 电脑上本人能派到推送，手机也只列到默认档。
    let phone = phone_tiers(&[Tier::ReadOnly, Tier::Commit, Tier::PushPr, Tier::Merge]);
    assert_eq!(phone, vec![Tier::ReadOnly, Tier::Commit]);
}

#[test]
fn agent_assignee_new_or_existing_thread() {
    let fresh = parse_ok(json!({ "assignee": {
        "kind": "agent", "thread_id": null, "workspace_uuid": "w1", "model_key": "m1" } }));
    assert_eq!(fresh.input.assignee_kind, AssigneeKind::Agent);
    assert_eq!(fresh.input.assignee_thread_id, None);
    assert_eq!(fresh.input.workspace_uuid.as_deref(), Some("w1"));
    assert_eq!(fresh.input.model_key.as_deref(), Some("m1"));
    let existing = parse_ok(json!({ "assignee": { "kind": "agent", "thread_id": "t1" } }));
    assert_eq!(existing.input.assignee_thread_id.as_deref(), Some("t1"));
    assert_eq!(
        parse_code(json!({ "assignee": { "kind": "boss" } })),
        code::BAD_REQUEST
    );
    assert_eq!(parse_code(json!({ "assignee": null })), code::BAD_REQUEST);
}

#[test]
fn colleague_is_created_as_self_then_dispatched() {
    let args = parse_ok(json!({ "assignee": {
        "kind": "colleague", "colleague_id": "u-9", "display": "张三" } }));
    assert_eq!(args.input.assignee_kind, AssigneeKind::SelfUser);
    assert_eq!(
        args.colleague,
        Some(ColleaguePick {
            user_uuid: "u-9".into(),
            display: "张三".into()
        })
    );
    assert_eq!(
        parse_code(json!({ "assignee": { "kind": "colleague" } })),
        code::BAD_REQUEST
    );
}

#[test]
fn reviewer_agent_needs_a_thread_other_than_the_assignee() {
    let ok = parse_ok(json!({
        "assignee": { "kind": "agent", "thread_id": "t1" },
        "reviewer": { "kind": "agent", "thread_id": "t2" } }));
    assert_eq!(ok.input.reviewer_kind, Some(ReviewerKind::Agent));
    assert_eq!(ok.input.reviewer_thread_id.as_deref(), Some("t2"));
    assert_eq!(
        parse_code(json!({
            "assignee": { "kind": "agent", "thread_id": "t1" },
            "reviewer": { "kind": "agent", "thread_id": "t1" } })),
        code::BAD_REQUEST
    );
    assert_eq!(
        parse_code(json!({ "reviewer": { "kind": "agent" } })),
        code::BAD_REQUEST
    );
}

#[test]
fn ten_per_device_per_minute() {
    let now = Instant::now();
    let mut rate = RateLimit::default();
    for _ in 0..RATE_MAX {
        assert!(rate.admit("d1", now));
    }
    assert!(!rate.admit("d1", now));
    assert!(rate.admit("d2", now), "counted per device");
    assert!(rate.admit("d1", now + RATE_WINDOW), "window slides");
}

#[test]
fn host_errors_map_to_ack_codes() {
    let error = |code: &str| SerializableError::new(code, "x");
    assert_eq!(
        create_refusal(&error(ISSUE_INVALID_INPUT)).code,
        code::BAD_REQUEST
    );
    assert_eq!(
        create_refusal(&error(ISSUE_REVIEWER_IS_ASSIGNEE)).code,
        code::BAD_REQUEST
    );
    assert_eq!(
        create_refusal(&error(ISSUE_STORE_FAILED)).code,
        code::INTERNAL
    );
    assert_eq!(
        create_refusal(&error("SCOPE_MISMATCH")).code,
        code::REJECTED
    );
}

#[test]
fn due_wire_carries_an_offset() {
    assert_eq!(due_wire(None), None);
    let wire = due_wire(Some(1_765_209_600_000)).expect("wire");
    assert!(!wire.ends_with('Z'));
}

#[test]
fn todo_frames_are_taken_on_the_host() {
    assert!(handles(types::TODO_FORM) && handles(types::TODO_CREATE));
    assert!(!handles(types::TODO_LIST));
}
