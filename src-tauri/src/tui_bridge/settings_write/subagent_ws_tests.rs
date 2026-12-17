use super::*;
use crate::tui_bridge::protocol::reply_line;
use crate::tui_bridge::protocol_settings_write::codes;

fn wire(error: BridgeError) -> Value {
    let line = reply_line(1, &Err(error));
    serde_json::from_str::<Value>(&line).unwrap_or_default()["error"].clone()
}

fn policy() -> SandboxGcPolicy {
    SandboxGcPolicy {
        idle_days: 7,
        max_repo_gb: None,
        shadow_warn_gb: Some(5),
    }
}

#[test]
fn shape_merges_the_policy_with_sidecar_excludes() {
    let general = json!({
        "subagent_shadow_excludes": ["node_modules/"],
        "limits": {"subagent_shadow_excludes": {"max_items": 50, "max_chars": 200}},
    });
    let shaped = shape(&policy(), Some(&general));
    assert_eq!(shaped["idle_days"], json!(7));
    assert_eq!(shaped["max_repo_gb"], Value::Null);
    assert_eq!(shaped["shadow_warn_gb"], json!(5));
    assert_eq!(shaped["shadow_excludes"], json!(["node_modules/"]));
    assert_eq!(
        shaped["limits"]["shadow_excludes"],
        json!({"max_items": 50, "max_chars": 200})
    );
    for (field, min, max) in LIMITS {
        assert_eq!(shaped["limits"][field], json!({"min": min, "max": max}));
    }
}

#[test]
fn shape_without_sidecar_leaves_excludes_null() {
    let shaped = shape(&policy(), None);
    assert_eq!(shaped["shadow_excludes"], Value::Null);
    assert_eq!(shaped["limits"]["shadow_excludes"], Value::Null);
    assert_eq!(shaped["idle_days"], json!(7));
}

#[test]
fn null_gb_means_unlimited_and_missing_means_unchanged() {
    let wanted = pick(&json!({"max_repo_gb": null, "idle_days": 3}), &FIELDS).unwrap_or_default();
    let patch = gc_patch(&wanted);
    assert_eq!(patch.idle_days, Some(3));
    assert_eq!(patch.max_repo_gb, Some(None));
    assert_eq!(patch.shadow_warn_gb, None);

    let only_excludes = pick(&json!({"shadow_excludes": ["a"]}), &FIELDS).unwrap_or_default();
    assert!(gc_patch(&only_excludes).is_empty());
}

#[test]
fn kinds_are_checked_before_anything_is_written() {
    assert!(pick(&json!({"max_repo_gb": "10"}), &FIELDS).is_err());
    assert!(pick(&json!({"idle_days": null}), &FIELDS).is_err());
    assert!(pick(&json!({"shadow_excludes": [1]}), &FIELDS).is_err());
}

#[test]
fn errors_map_to_section_90() {
    let body = wire(from_error(SubagentWsError::OutOfRange {
        field: "idle_days",
        min: 1,
        max: 30,
    }));
    assert_eq!(body["code"], codes::SETTINGS_OUT_OF_RANGE);
    assert_eq!(body["field"], "idle_days");
    assert_eq!(body["min"], 1);
    assert_eq!(body["max"], 30);
    let body = wire(from_error(SubagentWsError::Storage("disk".to_owned())));
    assert_eq!(body["code"], codes::SETTINGS_WRITE_FAILED);
}

#[test]
fn a_failure_after_the_excludes_were_written_is_partial() {
    let body = wire(after(&[], "idle_days", errors::write_failed()));
    assert_eq!(body["code"], codes::SETTINGS_WRITE_FAILED);
    let body = wire(after(
        &["shadow_excludes"],
        "idle_days",
        errors::write_failed(),
    ));
    assert_eq!(body["code"], codes::SETTINGS_PARTIAL);
    assert_eq!(body["applied"], json!(["shadow_excludes"]));
    assert_eq!(body["failed"]["field"], "idle_days");
}
