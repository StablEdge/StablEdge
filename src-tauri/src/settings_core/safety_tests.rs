use serde_json::json;

use super::*;

#[test]
fn general_fields_follow_the_writable_order() {
    let mut patch = SafetyPatch::default();
    patch
        .general
        .insert(fields::UNTIMED_CARD_CATEGORIES.to_owned(), json!([]));
    patch
        .general
        .insert(fields::APPROVAL_TIMEOUT_SECONDS.to_owned(), json!(120));
    assert_eq!(
        general_fields(&patch),
        vec![
            fields::APPROVAL_TIMEOUT_SECONDS,
            fields::UNTIMED_CARD_CATEGORIES
        ]
    );
    assert!(general_fields(&SafetyPatch::default()).is_empty());
}

#[test]
fn user_config_fields_list_only_what_the_patch_carries() {
    let patch = SafetyPatch {
        terminal_logs_readable: Some(true),
        ..SafetyPatch::default()
    };
    assert_eq!(
        user_config_fields(&patch),
        vec![fields::TERMINAL_LOGS_READABLE]
    );
    let both = SafetyPatch {
        access_scope: Some(ScopeValue::Full),
        terminal_logs_readable: Some(false),
        ..SafetyPatch::default()
    };
    assert_eq!(
        user_config_fields(&both),
        vec![fields::ACCESS_SCOPE, fields::TERMINAL_LOGS_READABLE]
    );
}

#[test]
fn field_names_match_the_stores() {
    // 等待时间、卡片时限与 sidecar 同名，全局访问范围与 `UserConfig` 同名（桥协议照这些名字）。
    assert_eq!(fields::APPROVAL_TIMEOUT_SECONDS, "approval_timeout_seconds");
    assert_eq!(fields::UNTIMED_CARD_CATEGORIES, "untimed_card_categories");
    assert_eq!(fields::ACCESS_SCOPE, "access_scope");
    for (name, section) in general::WRITABLE {
        if [
            fields::APPROVAL_TIMEOUT_SECONDS,
            fields::UNTIMED_CARD_CATEGORIES,
        ]
        .contains(&name)
        {
            assert_eq!(section, sections::SAFETY);
        }
    }
}
