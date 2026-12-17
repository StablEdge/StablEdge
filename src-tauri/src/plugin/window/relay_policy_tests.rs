//! 窗口中继判定规则：方法 → 能力、时限关系、入口校验、结论清洗、事件投递目标。

use std::collections::BTreeMap;

use serde_json::json;

use super::relay_policy::*;
use super::relay_types::{PluginWindowRelayError, PluginWindowRelayOutcome};
use crate::plugin::generated_workspace_protocol::{errors, events, methods};
use crate::plugin::registry_permissions::{
    PERMISSION_ACCOUNT_BALANCE, PERMISSION_ACCOUNT_USAGE, PERMISSION_ACCOUNT_USAGE_MODELS,
    PERMISSION_AGENT_LITE, PERMISSION_AGENT_TRIGGER,
};
use crate::plugin::workspace::sdk_request_script::{
    AGENT_SEND_BRIDGE_TIMEOUT_MS, DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS,
};

const WINDOW_A: &str = "plugin-window-a";
const WINDOW_B: &str = "plugin-window-b";
const INSTANCE_A: &str = "instance-a";
const INSTANCE_B: &str = "instance-b";

#[test]
fn every_relayed_method_maps_to_its_capability() {
    let cases = [
        (methods::AGENT_LITE_SEND, PERMISSION_AGENT_LITE),
        (methods::AGENT_LITE_STOP, PERMISSION_AGENT_LITE),
        (methods::AGENT_LITE_THREADS_LIST, PERMISSION_AGENT_LITE),
        (methods::AGENT_LITE_THREADS_GET, PERMISSION_AGENT_LITE),
        (methods::AGENT_LITE_MODELS_LIST, PERMISSION_AGENT_LITE),
        (methods::AGENT_LITE_PROJECTS_LIST, PERMISSION_AGENT_LITE),
        (methods::AGENT_LITE_REVEAL, PERMISSION_AGENT_LITE),
        (methods::AGENT_TRIGGER, PERMISSION_AGENT_TRIGGER),
        (methods::ACCOUNT_BALANCE_GET, PERMISSION_ACCOUNT_BALANCE),
        (
            methods::ACCOUNT_USAGE_BY_MODEL,
            PERMISSION_ACCOUNT_USAGE_MODELS,
        ),
        (methods::ACCOUNT_USAGE_GET, PERMISSION_ACCOUNT_USAGE),
    ];
    for (method, capability) in cases {
        assert_eq!(required_capability(method), Some(capability), "{method}");
        assert!(RELAY_CAPABILITIES.contains(&capability), "{capability}");
    }
}

#[test]
fn methods_outside_the_relay_are_rejected() {
    for method in [
        "agent.context.publish",
        "agent.capture",
        "storage.kv.get",
        "",
    ] {
        assert_eq!(required_capability(method), None, "{method}");
        let error = admit_method(method, &json!({}), true).expect_err(method);
        assert_eq!(error.code, errors::PLUGIN_WORKSPACE_INVALID_REQUEST);
    }
}

#[test]
fn run_methods_wait_longer_than_the_engine_and_others_finish_before_the_bridge() {
    let engine = std::time::Duration::from_secs(MAIN_ACCEPT_TIMEOUT_SECS);
    // 壳页 bridge 的两档时限取 SDK 注入的真实常量（契约第 23 条）。
    let bridge = std::time::Duration::from_millis(DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS);
    let send_bridge = std::time::Duration::from_millis(AGENT_SEND_BRIDGE_TIMEOUT_MS);
    for method in [methods::AGENT_LITE_SEND, methods::AGENT_TRIGGER] {
        assert!(relay_timeout(method) > engine, "{method}");
        assert!(relay_timeout(method) < send_bridge, "{method}");
    }
    assert_eq!(relay_timeout(methods::AGENT_LITE_SEND), SEND_RELAY_TIMEOUT);
    assert!(relay_timeout(methods::ACCOUNT_BALANCE_GET) < bridge);
    assert!(relay_timeout(methods::AGENT_LITE_THREADS_LIST) < bridge);
}

#[test]
fn capture_fields_are_refused_for_run_methods() {
    for method in [methods::AGENT_LITE_SEND, methods::AGENT_TRIGGER] {
        for field in CAPTURE_FIELDS {
            let params = json!({ "text": "hi", *field: "x" });
            let error = admit_method(method, &params, false).expect_err(field);
            assert_eq!(error.code, errors::PLUGIN_WORKSPACE_PERMISSION_DENIED);
        }
        let empty = json!({ "text": "hi", CAPTURE_FIELDS[0]: null });
        assert!(admit_method(method, &empty, false).is_ok(), "{method}");
    }
}

#[test]
fn reveal_requires_user_activation() {
    let error = admit_method(methods::AGENT_LITE_REVEAL, &json!({}), false).expect_err("reveal");
    assert_eq!(error.code, errors::PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED);
    let ok = admit_method(methods::AGENT_LITE_REVEAL, &json!({}), true);
    assert_eq!(ok.expect("reveal"), Some(PERMISSION_AGENT_LITE));
}

#[test]
fn profile_status_is_relayed_without_a_capability() {
    let method = methods::PROFILE_SET_STATUS;
    assert!(DECLARATION_CHECKED_METHODS.contains(&method));
    assert_eq!(required_capability(method), None);
    let params = json!({ "item_id": "timer_status", "text": "5 min" });
    assert_eq!(admit_method(method, &params, false).expect(method), None);
    let error = admit_method(method, &json!("x"), false).expect_err("string params");
    assert_eq!(error.code, errors::PLUGIN_WORKSPACE_INVALID_REQUEST);
    assert!(relay_timeout(method) < SEND_RELAY_TIMEOUT);
}

#[test]
fn chat_insert_chip_needs_a_gesture_but_no_capability() {
    let method = methods::CHAT_INSERT_CHIP;
    assert!(DECLARATION_CHECKED_METHODS.contains(&method));
    assert!(USER_ACTIVATION_METHODS.contains(&method));
    assert_eq!(required_capability(method), None);
    let params = json!({ "chip": "weekly-report", "label": "week 47" });
    // 有手势就放行，且不要求任何能力：声明由主窗口按宿主给的 plugin_id 核。
    assert_eq!(admit_method(method, &params, true).expect(method), None);
    let error = admit_method(method, &params, false).expect_err("no gesture");
    assert_eq!(error.code, errors::PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED);
    let error = admit_method(method, &json!("x"), true).expect_err("string params");
    assert_eq!(error.code, errors::PLUGIN_WORKSPACE_INVALID_REQUEST);
    assert_eq!(relay_timeout(method), DEFAULT_RELAY_TIMEOUT);
}

#[test]
fn reveal_and_insert_chip_bring_the_main_window_forward() {
    assert!(FOCUS_MAIN_ON_SUCCESS_METHODS.contains(&methods::AGENT_LITE_REVEAL));
    assert!(FOCUS_MAIN_ON_SUCCESS_METHODS.contains(&methods::CHAT_INSERT_CHIP));
    assert!(!FOCUS_MAIN_ON_SUCCESS_METHODS.contains(&methods::AGENT_LITE_SEND));
    assert!(!FOCUS_MAIN_ON_SUCCESS_METHODS.contains(&methods::PROFILE_SET_STATUS));
}

#[test]
fn only_gesture_methods_require_user_activation() {
    assert!(USER_ACTIVATION_METHODS.contains(&methods::AGENT_LITE_REVEAL));
    let status = json!({ "item_id": "timer_status", "text": "5 min" });
    assert!(admit_method(methods::PROFILE_SET_STATUS, &status, false).is_ok());
    assert!(admit_method(methods::ACCOUNT_USAGE_GET, &json!({}), false).is_ok());
}

#[test]
fn params_must_be_an_object() {
    let error = admit_method(methods::ACCOUNT_USAGE_GET, &json!([1]), false).expect_err("array");
    assert_eq!(error.code, errors::PLUGIN_WORKSPACE_INVALID_REQUEST);
}

fn failure(code: &str, details: &[(&str, &str)]) -> PluginWindowRelayOutcome {
    let details: BTreeMap<String, String> = details
        .iter()
        .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
        .collect();
    PluginWindowRelayOutcome {
        ok: false,
        result: Some(json!({ "leak": true })),
        error: Some(PluginWindowRelayError {
            code: code.to_string(),
            message: "boom".to_string(),
            retryable: true,
            details: (!details.is_empty()).then_some(details),
        }),
    }
}

#[test]
fn sanitize_keeps_only_contract_detail_keys_with_code_values() {
    let outcome = failure(
        errors::PLUGIN_AGENT_LITE_UNAVAILABLE,
        &[
            ("reason", "main_window_closed"),
            ("field", "has space"),
            ("host_error_code", "AUTH_REQUIRED"),
            ("path", "C:/secret"),
        ],
    );
    let cleaned = sanitize_outcome(outcome);
    assert!(!cleaned.ok);
    assert!(cleaned.result.is_none());
    let error = cleaned.error.expect("error");
    assert_eq!(error.code, errors::PLUGIN_AGENT_LITE_UNAVAILABLE);
    assert!(error.retryable);
    let details = error.details.expect("details");
    let keys: Vec<&str> = details.keys().map(String::as_str).collect();
    assert_eq!(keys, vec!["host_error_code", "reason"]);
}

#[test]
fn sanitize_keeps_bracketed_field_paths_but_not_in_error_codes() {
    let cleaned = sanitize_outcome(failure(
        errors::PLUGIN_AGENT_LITE_UNAVAILABLE,
        &[("field", "summon.skills[3]")],
    ));
    let details = cleaned.error.expect("error").details.expect("details");
    assert_eq!(
        details.get("field").map(String::as_str),
        Some("summon.skills[3]")
    );
    let bad_code = sanitize_outcome(failure("CODE[1]", &[]));
    assert_eq!(
        bad_code.error.expect("error").code,
        errors::PLUGIN_WORKSPACE_INVALID_REQUEST
    );
}

#[test]
fn sanitize_drops_empty_details_and_replaces_malformed_errors() {
    let only_bad = sanitize_outcome(failure(
        errors::PLUGIN_AGENT_LITE_UNAVAILABLE,
        &[("x", "y")],
    ));
    assert!(only_bad.error.expect("error").details.is_none());
    let bad_code = sanitize_outcome(failure("not a code", &[]));
    let error = bad_code.error.expect("error");
    assert_eq!(error.code, errors::PLUGIN_WORKSPACE_INVALID_REQUEST);
    assert!(!error.retryable);
    let missing = PluginWindowRelayOutcome {
        ok: false,
        result: None,
        error: None,
    };
    let error = sanitize_outcome(missing).error.expect("error");
    assert_eq!(error.code, errors::PLUGIN_WORKSPACE_INVALID_REQUEST);
}

#[test]
fn sanitize_success_always_carries_a_result_and_no_error() {
    let outcome = PluginWindowRelayOutcome {
        ok: true,
        result: None,
        error: failure("X", &[]).error,
    };
    let cleaned = sanitize_outcome(outcome);
    assert!(cleaned.ok);
    assert_eq!(cleaned.result, Some(serde_json::Value::Null));
    assert!(cleaned.error.is_none());
}

fn windows() -> Vec<RelayWindow> {
    [(WINDOW_A, INSTANCE_A), (WINDOW_B, INSTANCE_B)]
        .into_iter()
        .map(|(label, instance_id)| RelayWindow {
            label: label.to_string(),
            instance_id: instance_id.to_string(),
        })
        .collect()
}

#[test]
fn run_events_go_only_to_the_originating_window_with_agent_lite() {
    let all = windows();
    let granted = |_: &str, caps: &[&str]| caps == [PERMISSION_AGENT_LITE];
    let targets = plan_event_targets(events::AGENT_LITE_RUN, Some(INSTANCE_B), &all, granted);
    assert_eq!(targets.expect("targets"), vec![all[1].clone()]);
    let revoked = plan_event_targets(events::AGENT_LITE_RUN, Some(INSTANCE_B), &all, |_, _| false);
    assert!(revoked.expect("targets").is_empty());
    let closed = plan_event_targets(events::AGENT_LITE_RUN, Some("gone"), &all, granted);
    assert!(closed.expect("targets").is_empty());
}

#[test]
fn account_changed_goes_to_every_window_holding_an_account_capability() {
    let all = windows();
    let holds = |instance: &str, caps: &[&str]| {
        instance == INSTANCE_A && caps.contains(&PERMISSION_ACCOUNT_USAGE)
    };
    let targets = plan_event_targets(events::ACCOUNT_CHANGED, None, &all, holds);
    assert_eq!(targets.expect("targets"), vec![all[0].clone()]);
}

#[test]
fn events_with_wrong_shape_or_name_are_rejected() {
    let all = windows();
    let cases = [
        (events::AGENT_LITE_RUN, None),
        (events::ACCOUNT_CHANGED, Some(INSTANCE_A)),
        ("plugin.lifecycle", None),
    ];
    for (event, instance) in cases {
        let result = plan_event_targets(event, instance, &all, |_, _| true);
        let error = result.expect_err(event);
        assert_eq!(error.code, errors::PLUGIN_WORKSPACE_INVALID_REQUEST);
    }
}
