use serde_json::json;

use super::*;

#[test]
fn settings_changed_fields_match_the_wire_params() {
    assert_eq!(core::CHANGED_FIELD_KIND, fields::KIND);
    assert_eq!(core::CHANGED_FIELD_COMMAND_LINES, fields::COMMAND_LINES);
}

#[test]
fn parse_reads_kind_and_both_command_lines() {
    let change = parse_change(&json!({
        "kind": "cmd",
        "command_lines": { "power_shell": "pwsh -NoExit", "cmd": "" },
    }))
    .unwrap();
    assert_eq!(change.kind.as_deref(), Some("cmd"));
    assert_eq!(change.power_shell.as_deref(), Some("pwsh -NoExit"));
    // 空串保留下来，交给 core 当「恢复默认」。
    assert_eq!(change.cmd.as_deref(), Some(""));
}

#[test]
fn parse_treats_missing_and_null_as_unchanged() {
    let change = parse_change(&json!({ "kind": null, "command_lines": { "cmd": null } })).unwrap();
    assert_eq!(change, DefaultShellChange::default());
    assert_eq!(
        parse_change(&json!({})).unwrap(),
        DefaultShellChange::default()
    );
}

#[test]
fn parse_rejects_wrong_types_with_field() {
    let error = parse_change(&json!({ "kind": 1 })).unwrap_err();
    assert_eq!(error.code, SETTINGS_INVALID);
    assert_eq!(error.detail.extra[fields::FIELD], fields::KIND);
    let error = parse_change(&json!({ "command_lines": "pwsh" })).unwrap_err();
    assert_eq!(error.detail.extra[fields::FIELD], fields::COMMAND_LINES);
    let error = parse_change(&json!({ "command_lines": { "cmd": true } })).unwrap_err();
    assert_eq!(error.code, SETTINGS_INVALID);
}

#[test]
fn problems_map_to_bridge_codes() {
    assert_eq!(
        problem_error(ChangeProblem::NotEditable).code,
        bridge_codes::UNSUPPORTED
    );
    assert_eq!(
        problem_error(ChangeProblem::Empty).code,
        bridge_codes::BAD_REQUEST
    );
    let invalid = problem_error(ChangeProblem::BadKind);
    assert_eq!(invalid.code, SETTINGS_INVALID);
    assert_eq!(
        invalid.detail.message_key.as_deref(),
        Some(keys::VALUE_INVALID)
    );
    assert!(invalid
        .detail
        .params
        .iter()
        .any(|(name, value)| name == "allowed" && value == "power_shell, cmd"));
}

#[test]
fn invalid_kind_is_rejected_before_touching_prefs() {
    // 校验在拿 AppState 之前：测试里没有宿主上下文，回的仍是取值不合法而不是「没就绪」。
    if !core::editable() {
        return;
    }
    let error = set(&json!({ "kind": "bash" })).unwrap_err();
    assert_eq!(error.code, SETTINGS_INVALID);
}

#[test]
fn capability_is_the_method_family_name() {
    assert_eq!(capabilities(), ["settings.default_shell"]);
}
