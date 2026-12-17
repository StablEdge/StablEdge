use std::collections::BTreeMap;

use serde_json::json;

use super::request::{declared_insert, validate_overrides};
use super::resolve_tests::{chip_manifest_json, FILE};
use super::view::PluginChatChipOverrides;
use crate::plugin::codes::{
    PLUGIN_CHAT_CHIP_RESOURCE_INVALID, PLUGIN_CHAT_CHIP_TOO_LARGE, PLUGIN_INVALID_REQUEST,
};
use crate::plugin::manifest::PluginManifest;

fn files() -> BTreeMap<String, String> {
    BTreeMap::from([(FILE.to_owned(), "b".repeat(64))])
}

fn code_of(overrides: serde_json::Value) -> Option<String> {
    let overrides: PluginChatChipOverrides = serde_json::from_value(overrides).unwrap();
    validate_overrides(&overrides, &files())
        .err()
        .map(|error| error.code)
}

#[test]
fn overrides_within_limits_pass() {
    assert_eq!(
        code_of(json!({
            "label": "一".repeat(40),
            "ref": "r".repeat(256),
            "text": format!("{}\n", "x".repeat(1998)),
            "files": [FILE]
        })),
        None
    );
    assert_eq!(code_of(json!({})), None);
    assert_eq!(code_of(json!({"files": []})), None);
}

#[test]
fn oversize_overrides_are_rejected_not_truncated() {
    let eleven = vec![FILE; 11];
    for overrides in [
        json!({"label": "一".repeat(41)}),
        json!({"ref": "r".repeat(257)}),
        json!({"text": "x".repeat(2001)}),
        json!({"files": eleven}),
    ] {
        assert_eq!(
            code_of(overrides.clone()).as_deref(),
            Some(PLUGIN_CHAT_CHIP_TOO_LARGE),
            "{overrides}"
        );
    }
}

#[test]
fn bad_paths_and_text_are_rejected() {
    for path in [
        "payload/../plugin.json",
        "payload\\resources\\chips\\sample.png",
        "https://example.com/x.png",
        "payload/resources/chips/undeclared.png",
    ] {
        assert_eq!(
            code_of(json!({"files": [path]})).as_deref(),
            Some(PLUGIN_CHAT_CHIP_RESOURCE_INVALID),
            "{path}"
        );
    }
    for overrides in [
        json!({"label": "  "}),
        json!({"label": "两行\n标签"}),
        json!({"ref": ""}),
        json!({"text": " "}),
        json!({"text": "bell\u{7}"}),
        json!({"files": [FILE, FILE]}),
    ] {
        assert_eq!(
            code_of(overrides.clone()).as_deref(),
            Some(PLUGIN_INVALID_REQUEST),
            "{overrides}"
        );
    }
}

#[test]
fn unknown_override_fields_fail_to_parse() {
    assert!(serde_json::from_value::<PluginChatChipOverrides>(json!({"chip": "x"})).is_err());
}

#[test]
fn worker_insert_must_name_a_declared_chip_with_valid_overrides() {
    let manifest: PluginManifest = serde_json::from_value(chip_manifest_json()).unwrap();
    assert_eq!(declared_insert(&manifest, &json!({"ok": true})), Ok(None));
    let insert = declared_insert(
        &manifest,
        &json!({"insert": {"chip": "weekly-report", "label": "第 47 周", "ref": "week-47"}}),
    )
    .unwrap()
    .unwrap();
    assert_eq!(insert.chip, "weekly-report");
    assert_eq!(insert.reference.as_deref(), Some("week-47"));
    for bad in [
        json!({"insert": {"chip": "missing"}}),
        json!({"insert": {"chip": "weekly-report", "label": ""}}),
        json!({"insert": {"chip": "weekly-report", "files": ["payload/x"]}}),
        json!({"insert": {"chip": "weekly-report", "extra": 1}}),
        json!({"insert": "weekly-report"}),
    ] {
        assert!(declared_insert(&manifest, &bad).is_err(), "{bad}");
    }
}
