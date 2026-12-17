use serde_json::{json, Map, Value};

use super::rules::{
    changed_fields, check_base, check_limits, from_unprocessable, group_by_section,
};
use super::{fields, section_of, GeneralError, WRITABLE};
use crate::tui_bridge::protocol_settings_write::sections;

fn object(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn current() -> Value {
    json!({
        "max_iterations": 0,
        "harness_enabled": true,
        "lite_granular_todos_enabled": false,
        "subagent_max_concurrency": 3,
        "approval_timeout_seconds": 120,
        "limits": {
            "max_iterations": {"min": 0, "max": 999},
            "subagent_max_concurrency": {"min": 1, "max": 6},
        },
    })
}

#[test]
fn every_writable_field_has_one_section_and_the_host_only_field_is_not_writable() {
    for (field, section) in WRITABLE {
        assert_eq!(section_of(field), Some((field, section)));
    }
    assert_eq!(section_of(fields::CONFIRMATION_ENABLED), None);
    assert_eq!(section_of(fields::LIMITS), None);
}

#[test]
fn base_only_compares_the_fields_it_carries() {
    let now = current();
    assert!(check_base(&now, &object(json!({"max_iterations": 0}))).is_ok());
    let stale = check_base(
        &now,
        &object(json!({"max_iterations": 5, "harness_enabled": true})),
    );
    assert_eq!(
        stale,
        Err(GeneralError::Stale {
            current: now.clone()
        })
    );
    // 当前没有这个字段（老 sidecar）：只有 base 写 null 才算一致。
    assert!(check_base(&now, &object(json!({"prompt_cache_ttl": null}))).is_ok());
    assert!(check_base(&now, &object(json!({"prompt_cache_ttl": "5m"}))).is_err());
}

#[test]
fn limits_report_min_and_max_and_skip_fields_without_limits() {
    let now = current();
    assert!(check_limits(&now, &object(json!({"max_iterations": 999}))).is_ok());
    assert_eq!(
        check_limits(&now, &object(json!({"subagent_max_concurrency": 7}))),
        Err(GeneralError::OutOfRange {
            field: fields::SUBAGENT_MAX_CONCURRENCY,
            min: 1,
            max: 6
        })
    );
    assert_eq!(
        check_limits(&now, &object(json!({"max_iterations": -1}))),
        Err(GeneralError::OutOfRange {
            field: fields::MAX_ITERATIONS,
            min: 0,
            max: 999
        })
    );
    // 类型不对留给 sidecar；没有 limits 的字段不查。
    assert!(check_limits(&now, &object(json!({"max_iterations": "x"}))).is_ok());
    assert!(check_limits(&now, &object(json!({"approval_timeout_seconds": 9999}))).is_ok());
    // 老 sidecar 不带 limits：一律不查。
    assert!(check_limits(&json!({}), &object(json!({"max_iterations": 1_000_000}))).is_ok());
}

#[test]
fn only_changed_fields_are_written_and_grouped_by_section() {
    let now = current();
    let changes = object(json!({
        "max_iterations": 0,
        "harness_enabled": false,
        "approval_timeout_seconds": 180,
        "prompt_cache_ttl": "1h",
    }));
    let changed = changed_fields(&now, &changes);
    assert_eq!(
        changed,
        vec![
            fields::HARNESS_ENABLED,
            fields::APPROVAL_TIMEOUT_SECONDS,
            fields::PROMPT_CACHE_TTL
        ]
    );
    let groups = group_by_section(&changed);
    assert_eq!(groups[sections::RUNTIME], vec![fields::HARNESS_ENABLED]);
    assert_eq!(
        groups[sections::SAFETY],
        vec![fields::APPROVAL_TIMEOUT_SECONDS]
    );
    assert_eq!(groups[sections::MODELS], vec![fields::PROMPT_CACHE_TTL]);
    assert!(changed_fields(&now, &object(json!({"max_iterations": 0}))).is_empty());
}

#[test]
fn unprocessable_bodies_name_the_field() {
    let body = json!({"detail": [{
        "type": "less_than_equal",
        "loc": ["body", "approval_timeout_seconds"],
        "msg": "Input should be less than or equal to 360",
    }]});
    assert_eq!(
        from_unprocessable(&body),
        GeneralError::Invalid {
            field: fields::APPROVAL_TIMEOUT_SECONDS.to_owned(),
            detail: "Input should be less than or equal to 360".to_owned(),
        }
    );
    assert_eq!(
        from_unprocessable(&json!({})),
        GeneralError::Invalid {
            field: "body".to_owned(),
            detail: String::new(),
        }
    );
}
