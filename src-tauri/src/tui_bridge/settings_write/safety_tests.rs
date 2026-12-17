use serde_json::json;

use super::*;
use crate::thread_access_scope::effective::Lookup;
use crate::tui_bridge::protocol::reply_line;
use crate::tui_bridge::protocol_settings_write::codes;

fn code_of(error: BridgeError) -> Value {
    let line = reply_line(1, &Err(error));
    serde_json::from_str::<Value>(&line).unwrap_or_default()["error"]["code"].clone()
}

fn inputs(general: Option<Value>) -> SafetyInputs {
    SafetyInputs {
        general,
        global_scope: ScopeValue::Restricted,
        thread: Some(Lookup::FollowGlobal),
        terminal_logs_readable: false,
        cli_unattended_profile: RemotePermission::ReadOnly,
    }
}

fn sidecar() -> Value {
    json!({
        "agent_safety_confirmation_enabled": true,
        "approval_timeout_seconds": 120,
        "untimed_card_categories": ["question"],
        "card_timeout_categories": ["question", "approval"],
        "limits": {"approval_timeout_seconds": {"min": 60, "max": 360}, "max_iterations": {"min": 0, "max": 999}},
    })
}

fn object(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

#[test]
fn shape_adds_categories_and_only_the_timeout_limit() {
    let shaped = shape(&inputs(Some(sidecar())));
    assert_eq!(shaped["confirmation_enabled"], json!(true));
    assert_eq!(
        shaped["card_timeout_categories"],
        json!(["question", "approval"])
    );
    assert_eq!(
        shaped["limits"],
        json!({"approval_timeout_seconds": {"min": 60, "max": 360}})
    );
    // sidecar 没就绪：sidecar 那几项为 null，本地两项照旧。
    let offline = shape(&inputs(None));
    assert_eq!(offline["card_timeout_categories"], Value::Null);
    assert_eq!(offline["limits"], Value::Null);
    assert_eq!(offline["terminal_logs_readable"], json!(false));
}

#[test]
fn flat_uses_parameter_names() {
    let flat = flat(&shape(&inputs(Some(sidecar()))));
    assert_eq!(flat["access_scope"], json!("restricted"));
    assert_eq!(flat["thread_access_scope"], json!("restricted"));
    assert_eq!(flat["approval_timeout_seconds"], json!(120));
    assert_eq!(flat.len(), FIELDS.len());
}

#[test]
fn validate_checks_scope_words_limits_and_categories() {
    let current = shape(&inputs(Some(sidecar())));
    let bad_scope = validate(&current, &object(json!({"access_scope": "open"}))).err();
    assert_eq!(bad_scope.map(code_of), Some(json!(codes::SETTINGS_INVALID)));
    let too_long = validate(&current, &object(json!({"approval_timeout_seconds": 400}))).err();
    assert_eq!(
        too_long.map(code_of),
        Some(json!(codes::SETTINGS_OUT_OF_RANGE))
    );
    let unknown = validate(&current, &object(json!({"untimed_card_categories": ["x"]}))).err();
    assert_eq!(unknown.map(code_of), Some(json!(codes::SETTINGS_INVALID)));
    let fine = json!({"approval_timeout_seconds": 90, "untimed_card_categories": ["approval"], "thread_access_scope": "full"});
    assert!(validate(&current, &object(fine)).is_ok());
    // 老 sidecar 没给上下限和全集：交给它自己校验。
    let offline = shape(&inputs(None));
    assert!(validate(&offline, &object(json!({"approval_timeout_seconds": 5}))).is_ok());
}

#[test]
fn changes_skip_equal_values_but_pin_the_thread_when_global_moves() {
    let flat = flat(&shape(&inputs(Some(sidecar()))));
    let same = changes(&flat, &object(json!({"approval_timeout_seconds": 120})));
    assert!(same.is_empty());
    let pinned = changes(
        &flat,
        &object(json!({"access_scope": "full", "thread_access_scope": "restricted"})),
    );
    let names: Vec<&str> = pinned.iter().map(|change| change.field).collect();
    assert_eq!(names, vec!["access_scope", "thread_access_scope"]);
}

#[test]
fn loosening_is_only_the_three_directions() {
    let change = |field: &'static str, from: Value, to: Value| Change { field, from, to };
    assert!(is_loosening(&change(
        "confirmation_enabled",
        json!(true),
        json!(false)
    )));
    assert!(!is_loosening(&change(
        "confirmation_enabled",
        json!(false),
        json!(true)
    )));
    assert!(is_loosening(&change(
        "access_scope",
        json!("restricted"),
        json!("full")
    )));
    assert!(is_loosening(&change(
        "thread_access_scope",
        json!("restricted"),
        json!("full")
    )));
    assert!(!is_loosening(&change(
        "thread_access_scope",
        json!("full"),
        json!("full")
    )));
    assert!(is_loosening(&change(
        "terminal_logs_readable",
        json!(false),
        json!(true)
    )));
    // 加不计时的卡片类别、改等待时间都不算放宽。
    assert!(!is_loosening(&change(
        "untimed_card_categories",
        json!([]),
        json!(["approval"])
    )));
    assert!(!is_loosening(&change(
        "approval_timeout_seconds",
        json!(120),
        json!(360)
    )));
}

#[test]
fn patch_of_routes_each_field_to_its_store() {
    let flat = flat(&shape(&inputs(Some(sidecar()))));
    let wanted = object(json!({
        "confirmation_enabled": false,
        "approval_timeout_seconds": 90,
        "access_scope": "full",
        "terminal_logs_readable": true,
        "thread_access_scope": "restricted",
    }));
    let patch = patch_of(&changes(&flat, &wanted), Some("t1"));
    assert_eq!(patch.confirmation_enabled, Some(false));
    assert_eq!(
        patch.general,
        object(json!({"approval_timeout_seconds": 90}))
    );
    assert_eq!(patch.access_scope, Some(ScopeValue::Full));
    assert_eq!(patch.terminal_logs_readable, Some(true));
    assert_eq!(
        patch.thread,
        Some(ThreadScope {
            thread_id: "t1".to_owned(),
            scope: ScopeValue::Restricted,
        })
    );
}

#[test]
fn cli_profile_is_checked_loosening_upwards_and_routed_to_user_config() {
    let current = shape(&inputs(Some(sidecar())));
    assert_eq!(current["cli_unattended_profile"], json!("read-only"));
    let bad = validate(&current, &object(json!({"cli_unattended_profile": "root"}))).err();
    assert_eq!(bad.map(code_of), Some(json!(codes::SETTINGS_INVALID)));
    let change = |from: &str, to: &str| Change {
        field: "cli_unattended_profile",
        from: json!(from),
        to: json!(to),
    };
    assert!(is_loosening(&change("read-only", "workspace-write")));
    assert!(is_loosening(&change("workspace-write", "full")));
    assert!(!is_loosening(&change("full", "read-only")));
    assert!(!is_loosening(&change("full", "full")));
    let flat = flat(&current);
    let wanted = object(json!({"cli_unattended_profile": "full"}));
    let patch = patch_of(&changes(&flat, &wanted), None);
    assert_eq!(patch.cli_unattended_profile, Some(RemotePermission::Full));
    assert_eq!(
        crate::settings_core::safety::user_config_fields(&patch),
        vec!["cli_unattended_profile"]
    );
}

#[test]
fn failures_become_partial_once_something_was_written() {
    let failure = |applied: Vec<&'static str>| SafetyFailure {
        applied,
        field: "access_scope",
        error: SafetyStepError::Thread(crate::thread_access_scope::write::WriteError::NotFound),
    };
    assert_eq!(
        code_of(from_failure(failure(Vec::new()))),
        json!(codes::SETTINGS_INVALID)
    );
    assert_eq!(
        code_of(from_failure(failure(vec!["confirmation_enabled"]))),
        json!(codes::SETTINGS_PARTIAL)
    );
}

#[test]
fn thread_id_is_optional_text() {
    assert_eq!(thread_id(&json!({})).ok(), Some(None));
    assert_eq!(thread_id(&json!({"thread_id": ""})).ok(), Some(None));
    assert_eq!(
        thread_id(&json!({"thread_id": "t1"})).ok(),
        Some(Some("t1".to_owned()))
    );
    assert!(thread_id(&json!({"thread_id": 3})).is_err());
}
