use super::*;
use crate::tui_bridge::protocol::reply_line;
use crate::tui_bridge::protocol_settings_write::codes;

fn wire(error: BridgeError) -> Value {
    let line = reply_line(1, &Err(error));
    serde_json::from_str::<Value>(&line).unwrap_or_default()["error"].clone()
}

fn envelope() -> Value {
    json!({"success": true, "data": {
        "agent": "vendor/a",
        "planner": null,
        "critic": "auto",
        "efforts": {"agent": "high"},
    }})
}

fn now() -> Value {
    shape(
        Some(&envelope()),
        Some(vec!["vendor/b".to_owned()]),
        Some(&json!({"prompt_cache_ttl": "5m"})),
        &["vendor/a".to_owned(), "vendor/b".to_owned()],
    )
}

#[test]
fn shape_marks_unassigned_slots_auto_and_lists_slots() {
    let shaped = now();
    assert_eq!(
        shaped["assignments"],
        json!({"agent": "vendor/a", "planner": "auto", "critic": "auto"})
    );
    // 宿主开了 serde_json 的 preserve_order：槽位按 sidecar 给的顺序。
    assert_eq!(shaped["slots"], json!(["agent", "planner", "critic"]));
    assert_eq!(shaped["efforts"], json!({"agent": "high"}));
    assert_eq!(shaped["fallback_models"], json!(["vendor/b"]));
    assert_eq!(shaped["prompt_cache_ttl"], json!("5m"));
    assert_eq!(shaped["prompt_cache_ttls"], json!(["5m", "1h"]));
    assert_eq!(
        shaped["limits"]["fallback_models"]["max_items"],
        json!(MAX_FALLBACK_CHAIN_LENGTH)
    );
}

#[test]
fn shape_without_sidecar_or_migration_leaves_nulls() {
    let shaped = shape(None, None, None, &[]);
    assert_eq!(shaped["assignments"], Value::Null);
    assert_eq!(shaped["slots"], Value::Null);
    assert_eq!(shaped["fallback_models"], Value::Null);
    assert_eq!(shaped["prompt_cache_ttl"], Value::Null);
    assert_eq!(shaped["models"], json!([]));
}

#[test]
fn base_compares_only_the_slots_it_carries() {
    let current = now();
    let base = |value: Value| value.as_object().cloned().unwrap_or_default();
    assert!(base_matches(
        &current,
        &base(json!({"assignments": {"agent": "vendor/a"}}))
    ));
    assert!(!base_matches(
        &current,
        &base(json!({"assignments": {"planner": "vendor/a"}}))
    ));
    assert!(base_matches(
        &current,
        &base(json!({"fallback_models": ["vendor/b"]}))
    ));
    assert!(!base_matches(
        &current,
        &base(json!({"prompt_cache_ttl": "1h"}))
    ));
}

#[test]
fn body_carries_only_changed_slots_and_auto_clears() {
    let current = now();
    let wanted = pick(
        &json!({"assignments": {"agent": "auto", "planner": "vendor/b", "critic": null}}),
        &FIELDS,
    )
    .unwrap_or_default();
    let body = assignment_body(&current, &wanted).ok().flatten();
    assert_eq!(body, Some(json!({"agent": null, "planner": "vendor/b"})));

    let unchanged =
        pick(&json!({"assignments": {"agent": "vendor/a"}}), &FIELDS).unwrap_or_default();
    assert_eq!(assignment_body(&current, &unchanged).ok().flatten(), None);
}

#[test]
fn unknown_slots_and_bad_values_are_invalid() {
    let current = now();
    for params in [
        json!({"assignments": {"nope": "vendor/a"}}),
        json!({"assignments": {"agent": 3}}),
    ] {
        let wanted = pick(&params, &FIELDS).unwrap_or_default();
        let body = wire(
            assignment_body(&current, &wanted)
                .err()
                .unwrap_or_else(errors::write_failed),
        );
        assert_eq!(body["code"], codes::SETTINGS_INVALID);
        assert_eq!(body["field"], "assignments");
    }
}

#[test]
fn errors_map_to_section_90() {
    let body = wire(from_error("assignments", ModelsError::NotReady));
    assert_eq!(
        body["code"],
        crate::tui_bridge::protocol::settings::codes::SETTINGS_UNAVAILABLE
    );
    let rejected = ModelsError::Rejected {
        code: "MODEL_NOT_FOUND".to_owned(),
        message: "gone".to_owned(),
    };
    let body = wire(from_error("assignments", rejected));
    assert_eq!(body["code"], codes::SETTINGS_INVALID);
    assert_eq!(body["detail"], "MODEL_NOT_FOUND");
    let policy = ModelsError::Rejected {
        code: "MODEL_POLICY_UNAVAILABLE".to_owned(),
        message: String::new(),
    };
    let body = wire(from_error("assignments", policy));
    assert_eq!(
        body["code"],
        crate::tui_bridge::protocol::settings::codes::SETTINGS_UNAVAILABLE
    );
    let body = wire(from_error(
        "fallback_models",
        ModelsError::Storage("disk".to_owned()),
    ));
    assert_eq!(body["code"], codes::SETTINGS_WRITE_FAILED);
}
