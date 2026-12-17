use serde_json::json;

use super::*;
use crate::autostart::sides::{SCOPE_GUI, SCOPE_HOST};

#[test]
fn settings_changed_fields_match_the_reply_fields() {
    use crate::autostart::constants::{CHANGED_FIELD_ENABLED, CHANGED_FIELD_OTHER_ENABLED};
    assert_eq!(CHANGED_FIELD_ENABLED, fields::ENABLED);
    assert_eq!(CHANGED_FIELD_OTHER_ENABLED, fields::OTHER_ENABLED);
    assert_eq!(autostart::changed_fields(false), [fields::ENABLED]);
    assert_eq!(
        autostart::changed_fields(true),
        [fields::ENABLED, fields::OTHER_ENABLED]
    );
}

fn status(enabled: bool, other_enabled: bool, other_disabled: bool) -> AutostartStatus {
    AutostartStatus {
        supported: true,
        enabled,
        other_enabled,
        other_disabled,
    }
}

#[test]
fn reply_carries_every_field_and_the_scope() {
    let value = reply(&status(true, false, true), SCOPE_HOST);
    assert_eq!(
        value,
        json!({
            "supported": true,
            "enabled": true,
            "scope": "host",
            "other_enabled": false,
            "other_disabled": true,
        })
    );
    assert_eq!(
        reply(&status(false, true, false), SCOPE_GUI)["scope"],
        "gui"
    );
}

#[test]
fn parse_enabled_needs_a_boolean() {
    assert!(parse_enabled(&json!({ "enabled": true })).unwrap());
    assert!(!parse_enabled(&json!({ "enabled": false })).unwrap());
    for bad in [
        json!({}),
        json!({ "enabled": "on" }),
        json!({ "enabled": 1 }),
    ] {
        let error = parse_enabled(&bad).unwrap_err();
        assert_eq!(error.code, bridge_codes::BAD_REQUEST);
        assert_eq!(
            error.detail.message_key.as_deref(),
            Some(super::super::text::keys::MISSING_PARAM)
        );
    }
}

#[test]
fn only_the_terminal_host_lists_the_capability() {
    if crate::host::role::is_terminal_host() {
        assert_eq!(capabilities(), ["settings.autostart"]);
    } else {
        assert!(capabilities().is_empty());
    }
}

#[tokio::test]
async fn gui_host_answers_unsupported_without_touching_the_registry() {
    // 测试进程没标过角色，就是图形版：两个方法都在读写注册表之前回 UNSUPPORTED。
    if crate::host::role::is_terminal_host() {
        return;
    }
    let error = get().await.unwrap_err();
    assert_eq!(error.code, bridge_codes::UNSUPPORTED);
    assert_eq!(error.detail.message_key.as_deref(), Some(keys::HOST_ONLY));
    let error = set(&json!({ "enabled": true })).await.unwrap_err();
    assert_eq!(error.code, bridge_codes::UNSUPPORTED);
}
