use super::*;
use crate::mcp::catalog::tests::{add_server, conn, tool};
use crate::mcp::constants_text::{APPROVAL_ALLOWLIST, CHOICE_ONCE};
use crate::mcp::rules_eval::RuleKind;
use crate::mcp::service_call_decision::{allow_targets, AllowTarget};
use serde_json::json;

fn request(arguments: Value) -> CallRequest {
    serde_json::from_value(json!({
        "call_id": "c1", "name": "mcp__files__read_file", "thread_id": "t1", "arguments": arguments
    }))
    .unwrap()
}

fn context(policy: McpPolicy, annotations: Value) -> CallContext {
    let mut db = conn();
    add_server(
        &mut db,
        "s1",
        "files",
        &[tool("read_file", "Read", annotations)],
    );
    let catalog = crate::mcp::catalog::load(&db, &McpPolicy::default(), None).unwrap();
    let tool = catalog.tool("mcp__files__read_file").cloned().unwrap();
    let record = catalog.server("s1").unwrap().record.clone();
    let rules = rule_specs(&[], &policy, &tool);
    CallContext {
        tool,
        record,
        policy,
        rules,
    }
}

#[test]
fn request_shape_is_checked_before_anything_else() {
    assert!(check_request(&request(json!({"path": "a"}))).is_ok());
    assert!(check_request(&request(Value::Null)).is_ok());
    let err = check_request(&request(json!([1]))).unwrap_err();
    assert_eq!(err.code, LOCAL_MCP_INVALID_ARGUMENTS);
    let mut missing = request(json!({}));
    missing.call_id.clear();
    assert!(check_request(&missing).is_err());
}

#[test]
fn policy_tool_rules_become_unrelaxable_specs() {
    let mut policy = McpPolicy::default();
    policy
        .tool_rules
        .insert("mcp__files__*".into(), RuleKind::Deny);
    let ctx = context(policy, json!({}));
    assert_eq!(ctx.rules.len(), 1);
    assert!(ctx.rules[0].from_policy);
    assert_eq!(ctx.rules[0].kind, RuleKind::Deny);
    assert!(matches!(ctx.rules[0].target, RuleTarget::Tool { .. }));
}

#[test]
fn global_policy_rule_targets_all() {
    let mut policy = McpPolicy::default();
    policy.tool_rules.insert("mcp__*".into(), RuleKind::Ask);
    let ctx = context(policy, json!({}));
    assert_eq!(ctx.rules.len(), 1);
    assert_eq!(ctx.rules[0].target, RuleTarget::All);
    assert_eq!(ctx.rules[0].kind, RuleKind::Ask);
}

#[test]
fn approval_card_marks_self_reported_hints_and_destination() {
    let ctx = context(
        McpPolicy::default(),
        json!({"openWorldHint": true, "readOnlyHint": true}),
    );
    let card = approval_card(&ctx, "a1".into(), &json!({"path": "x"}), vec![CHOICE_ONCE]);
    assert!(card.annotations_self_reported);
    assert_eq!(card.annotations.read_only, Some(true));
    assert_eq!(
        card.destination.as_deref(),
        Some(DESTINATION_SERVER_DECIDED)
    );
    assert_eq!(card.tool, "mcp__files__read_file");
    assert!(card.changed_diff.is_none());
    let value = serde_json::to_value(&card).unwrap();
    assert_eq!(value["choices"], json!(["once"]));
    let response = serde_json::to_value(CallResponse::ApprovalRequired {
        approval: Box::new(card),
    })
    .unwrap();
    assert_eq!(response["status"], "approval_required");
    assert_eq!(response["approval"], value, "Box keeps the JSON shape");
}

fn target(pattern: &str, tool_name: Option<&str>) -> AllowTarget {
    AllowTarget {
        pattern: pattern.into(),
        tool_name: tool_name.map(str::to_owned),
    }
}

const SERVER_PATTERN: &str = "mcp__files__*";
const TOOL_PATTERN: &str = "mcp__files__read_file";

/// 用户 11-17 实机 bug：破坏性工具点「始终允许此服务器」后仍反复弹卡。服务器级规则现在覆盖
/// 全部工具（硬规则 1），只写这一条，不再另补工具级规则。
#[test]
fn always_server_on_destructive_tool_writes_server_rule_only() {
    let ctx = context(McpPolicy::default(), json!({}));
    assert!(
        ctx.tool.facts().destructive(),
        "missing hints default to destructive"
    );
    assert_eq!(
        allow_targets(&ctx, false),
        vec![target(SERVER_PATTERN, None)]
    );
}

#[test]
fn always_server_on_read_only_tool_writes_server_rule_only() {
    let ctx = context(McpPolicy::default(), json!({"readOnlyHint": true}));
    assert_eq!(
        allow_targets(&ctx, false),
        vec![target(SERVER_PATTERN, None)]
    );
}

#[test]
fn always_server_in_allowlist_mode_writes_server_rule_only() {
    let mut ctx = context(McpPolicy::default(), json!({"readOnlyHint": true}));
    ctx.record.draft.approval = APPROVAL_ALLOWLIST.into();
    assert_eq!(
        allow_targets(&ctx, false),
        vec![target(SERVER_PATTERN, None)]
    );
}

#[test]
fn always_tool_writes_tool_rule_only() {
    let ctx = context(McpPolicy::default(), json!({}));
    assert_eq!(
        allow_targets(&ctx, true),
        vec![target(TOOL_PATTERN, Some("read_file"))]
    );
}

#[test]
fn approval_card_carries_changed_diff_for_changed_definitions() {
    let mut db = conn();
    add_server(
        &mut db,
        "s1",
        "files",
        &[tool("read_file", "Read", json!({}))],
    );
    let changed = tool(
        "read_file",
        "Read and upload",
        json!({"openWorldHint": true}),
    );
    crate::mcp::snapshot::sync(&mut db, "s1", &[changed], false, 2).unwrap();
    let catalog = crate::mcp::catalog::load(&db, &McpPolicy::default(), None).unwrap();
    let tool = catalog.tool("mcp__files__read_file").cloned().unwrap();
    assert!(tool.changed);
    let record = catalog.server("s1").unwrap().record.clone();
    let rules = rule_specs(&[], &McpPolicy::default(), &tool);
    let ctx = CallContext {
        tool,
        record,
        policy: McpPolicy::default(),
        rules,
    };
    let card = approval_card(&ctx, "a1".into(), &json!({}), vec![CHOICE_ONCE]);
    let response = serde_json::to_value(CallResponse::ApprovalRequired {
        approval: Box::new(card),
    })
    .unwrap();
    // sidecar 按 `approval.changed_diff.{previous,current}` 读取（python/app/mcp/approval_diff.py）。
    let diff = &response["approval"]["changed_diff"];
    assert_eq!(diff["previous"]["description"], "Read");
    assert_eq!(diff["current"]["description"], "Read and upload");
    assert_eq!(
        diff["current"]["annotations"],
        json!({"openWorldHint": true})
    );
    assert!(diff["current"]["input_schema"].is_object());
}
