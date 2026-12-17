use serde_json::json;

use super::*;
use crate::tui_bridge::protocol::reply_line;

fn wire(error: BridgeError) -> serde_json::Value {
    let line = reply_line(1, &Err(error));
    serde_json::from_str::<serde_json::Value>(&line).unwrap_or_default()["error"].clone()
}

#[test]
fn out_of_range_carries_field_min_and_max() {
    let body = wire(from_user_config(UserConfigPatchError::OutOfRange {
        field: "output_retention_days",
        min: 1,
        max: 365,
    }));
    assert_eq!(body["code"], codes::SETTINGS_OUT_OF_RANGE);
    assert_eq!(body["field"], "output_retention_days");
    assert_eq!(body["min"], 1);
    assert_eq!(body["max"], 365);
    assert_eq!(body["message_key"], keys::OUT_OF_RANGE);
    assert_eq!(body["params"]["max"], "365");
}

#[test]
fn invalid_carries_the_reason_in_detail() {
    let body = wire(from_user_config(UserConfigPatchError::Invalid {
        field: "prompt_overrides",
        reason: InvalidReason::PromptOverride("duplicate".to_owned()),
    }));
    assert_eq!(body["code"], codes::SETTINGS_INVALID);
    assert_eq!(body["field"], "prompt_overrides");
    assert_eq!(body["detail"], "duplicate");
    let general = wire(from_general(GeneralError::Invalid {
        field: "max_iterations".to_owned(),
        detail: "Input should be a valid integer".to_owned(),
    }));
    assert_eq!(general["code"], codes::SETTINGS_INVALID);
    assert_eq!(general["field"], "max_iterations");
}

#[test]
fn storage_failures_do_not_leak_the_detail() {
    let body = wire(from_user_config(UserConfigPatchError::Storage {
        step: "save",
        detail: "C:/secret/path denied".to_owned(),
    }));
    assert_eq!(body["code"], codes::SETTINGS_WRITE_FAILED);
    assert!(!body.to_string().contains("secret"));
    let general = wire(from_general(GeneralError::Storage(
        "PERSIST_FAILED: x".to_owned(),
    )));
    assert_eq!(general["code"], codes::SETTINGS_WRITE_FAILED);
}

#[test]
fn host_only_stale_partial_and_unavailable_shapes() {
    let body = wire(from_general(GeneralError::HostOnly {
        field: "agent_safety_confirmation_enabled",
    }));
    assert_eq!(body["code"], codes::SETTINGS_HOST_ONLY);
    assert_eq!(body["field"], "agent_safety_confirmation_enabled");

    let body = wire(stale(json!({"max_iterations": 3})));
    assert_eq!(body["code"], codes::SETTINGS_STALE);
    assert_eq!(body["current"]["max_iterations"], 3);

    let failed = write_failed();
    let body = wire(partial(&["confirmation_enabled"], "access_scope", &failed));
    assert_eq!(body["code"], codes::SETTINGS_PARTIAL);
    assert_eq!(body["applied"], json!(["confirmation_enabled"]));
    assert_eq!(body["failed"]["field"], "access_scope");
    assert_eq!(body["failed"]["code"], codes::SETTINGS_WRITE_FAILED);

    let body = wire(from_general(GeneralError::Unavailable("down".to_owned())));
    assert_eq!(body["code"], SETTINGS_UNAVAILABLE);
}

#[test]
fn safety_step_errors_map_to_section_90() {
    let body = wire(from_thread_scope(ScopeWriteError::NotFound));
    assert_eq!(body["code"], codes::SETTINGS_INVALID);
    assert_eq!(body["field"], "thread_id");
    let body = wire(from_thread_scope(ScopeWriteError::Storage(
        "disk".to_owned(),
    )));
    assert_eq!(body["code"], codes::SETTINGS_WRITE_FAILED);
    let body = wire(from_confirmation(ConfirmationError::Global(
        "down".to_owned(),
    )));
    assert_eq!(body["code"], SETTINGS_UNAVAILABLE);
    let body = wire(from_confirmation(ConfirmationError::Storage(
        "disk".to_owned(),
    )));
    assert_eq!(body["code"], codes::SETTINGS_WRITE_FAILED);
}
