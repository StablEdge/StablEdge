//! 本族分派：前缀归属、能力串字面值、确认与参数校验、密钥分组视图不带值。

use serde_json::json;

use super::common::{optional_bool, require_confirm, string_list, string_map, text_keys, to_json};
use super::schedules::{page_limit, DEFAULT_RUNS_LIMIT};
use super::secret_groups::{move_by_id_error, view};
use super::*;
use crate::commands::error::SerializableError;
use crate::security::secret_env::codes::{SECRET_ENV_GROUP_FULL, SECRET_ENV_GROUP_NOT_FOUND};
use crate::security::secret_env::SecretEnvEntry;
use crate::tui_bridge::mode::keys::BAD_PARAM;
use crate::tui_bridge::protocol::codes;
use crate::tui_bridge::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED;
use crate::tui_bridge::protocol::sync::methods;

const ALL_METHODS: [&str; 27] = [
    methods::ISSUE_SYNC_PLATFORMS,
    methods::ISSUE_SYNC_CREDENTIALS_SAVE,
    methods::ISSUE_SYNC_DISCONNECT,
    methods::ISSUE_SYNC_VERIFY,
    methods::ISSUE_SYNC_TARGETS,
    methods::ISSUE_SYNC_WORK_ITEM_TYPES,
    methods::ISSUE_SYNC_BINDING_SAVE,
    methods::ISSUE_SYNC_CONFLICTS,
    methods::ISSUE_SYNC_CONFLICT_DISMISS,
    methods::ISSUE_SYNC_RETRY,
    methods::INTAKE_SETTINGS_GET,
    methods::INTAKE_SETTINGS_SAVE,
    methods::INTAKE_CHECK,
    methods::INTAKE_POLL_NOW,
    methods::EXT_SOURCE_STATUS,
    methods::EXT_SOURCE_SET_ENABLED,
    methods::EXT_SOURCE_REFRESH,
    methods::SECRET_GROUP_LIST,
    methods::SECRET_GROUP_RENAME,
    methods::SECRET_GROUP_MOVE,
    methods::SECRET_GROUP_DISSOLVE,
    methods::SCHEDULES_LIST,
    methods::SCHEDULES_SET_PAUSED,
    methods::SCHEDULES_CANCEL,
    methods::SCHEDULES_DELETE,
    methods::SCHEDULES_RUNS,
    methods::SCHEDULES_MARK_READ,
];

fn entry(name: &str, group: Option<(&str, &str)>) -> SecretEnvEntry {
    SecretEnvEntry {
        name: name.to_owned(),
        description: String::new(),
        group: group.map(|(_, name)| name.to_owned()),
        group_id: group.map(|(id, _)| id.to_owned()),
        created_at_ms: 1,
        updated_at_ms: 2,
        available: true,
        source: None,
    }
}

#[test]
fn every_method_has_one_of_the_declared_prefixes_and_a_family() {
    for method in ALL_METHODS {
        assert!(
            METHOD_PREFIXES.iter().any(|p| method.starts_with(p)),
            "{method}"
        );
        assert!(family_of(method).is_some(), "{method}");
    }
}

#[test]
fn families_follow_the_prefix() {
    assert_eq!(
        family_of(methods::ISSUE_SYNC_RETRY),
        Some(Family::IssueSync)
    );
    assert_eq!(family_of(methods::INTAKE_CHECK), Some(Family::Intake));
    assert_eq!(
        family_of(methods::EXT_SOURCE_REFRESH),
        Some(Family::ExtSource)
    );
    assert_eq!(
        family_of(methods::SECRET_GROUP_MOVE),
        Some(Family::SecretGroups)
    );
    assert_eq!(family_of(methods::SCHEDULES_RUNS), Some(Family::Schedules));
}

#[test]
fn neighbouring_names_are_not_claimed() {
    // `secret_env.list` 等属于别的支；`schedule.*`（单数）不是本族前缀。
    for method in [
        "secret_env.list",
        "secret_env.set",
        "schedule.list",
        "intakes.x",
        "issue.list",
    ] {
        assert!(family_of(method).is_none(), "{method}");
        assert!(
            !METHOD_PREFIXES.iter().any(|p| method.starts_with(p)),
            "{method}"
        );
    }
}

#[test]
fn capability_literals_match_the_client() {
    // tui `protocol/host_info.rs` 的常量逐字照抄；两边各有一条单测钉住。
    #[cfg(not(feature = "me"))]
    let expected = vec![
        "issue_sync.manage",
        "intake.manage",
        "secret_env.groups",
        "schedules.manage",
    ];
    // Me 档没有任务双向同步，不声明 `issue_sync.manage`。
    #[cfg(feature = "me")]
    let expected = vec!["intake.manage", "secret_env.groups", "schedules.manage"];
    assert_eq!(capabilities(), expected);
}

#[test]
fn destructive_calls_need_an_explicit_confirm() {
    for params in [
        json!({}),
        json!({"confirm": false}),
        json!({"confirm": "yes"}),
    ] {
        let error = require_confirm(&params).expect_err("not confirmed");
        assert_eq!(error.code, MANAGE_CONFIRM_REQUIRED);
        assert_eq!(
            error.detail.message_key.as_deref(),
            Some(text_keys::CONFIRM_REQUIRED)
        );
    }
    assert!(require_confirm(&json!({"confirm": true})).is_ok());
}

#[test]
fn credential_fields_must_be_strings_and_are_never_echoed() {
    let ok = string_map(&json!({"fields": {"a": "x", "b": ""}}), "fields")
        .expect("map")
        .expect("given");
    assert_eq!(ok.len(), 2);
    assert!(string_map(&json!({}), "fields").expect("absent").is_none());
    let error = string_map(&json!({"fields": {"a": 1}}), "fields").expect_err("bad");
    assert_eq!(error.code, codes::BAD_REQUEST);
    assert_eq!(error.detail.message_key.as_deref(), Some(BAD_PARAM));
    let secret = "s3cr3t-value";
    let error = string_map(&json!({"fields": {"token": [secret]}}), "fields").expect_err("bad");
    assert!(!error.message.contains(secret));
    assert!(error.detail.params.iter().all(|(_, v)| !v.contains(secret)));
}

#[test]
fn optional_params_have_defaults_but_reject_wrong_types() {
    assert!(!optional_bool(&json!({}), "unread_only").expect("default"));
    assert!(optional_bool(&json!({"unread_only": true}), "unread_only").expect("bool"));
    assert!(optional_bool(&json!({"unread_only": "yes"}), "unread_only").is_err());
    assert!(string_list(&json!({}), "run_ids")
        .expect("empty")
        .is_empty());
    assert_eq!(
        string_list(&json!({"run_ids": ["a", "b"]}), "run_ids").expect("list"),
        ["a", "b"]
    );
    assert!(string_list(&json!({"run_ids": "a"}), "run_ids").is_err());
}

#[test]
fn runs_page_limit_defaults_and_rejects_negative() {
    assert_eq!(page_limit(&json!({})).expect("default"), DEFAULT_RUNS_LIMIT);
    assert_eq!(page_limit(&json!({"limit": 10})).expect("given"), 10);
    assert!(page_limit(&json!({"limit": -1})).is_err());
    assert!(page_limit(&json!({"limit": "10"})).is_err());
}

#[test]
fn move_by_id_localizes_only_the_missing_group() {
    let error = move_by_id_error(SerializableError::new(SECRET_ENV_GROUP_NOT_FOUND, "gone"));
    assert_eq!(error.code, SECRET_ENV_GROUP_NOT_FOUND);
    assert_eq!(
        error.detail.message_key.as_deref(),
        Some(text_keys::GROUP_NOT_FOUND)
    );
    let full = move_by_id_error(SerializableError::new(SECRET_ENV_GROUP_FULL, "full"));
    assert_eq!(full.code, SECRET_ENV_GROUP_FULL);
    assert_eq!(full.detail.message_key, None);
}

#[test]
fn secret_group_view_lists_only_safe_fields() {
    let shaped = view(&[entry("A", Some(("g1", "deploy")))]);
    let row = &shaped["items"][0];
    assert_eq!(row["name"], "A");
    assert_eq!(row["group"], "deploy");
    assert_eq!(row["group_id"], "g1");
    assert_eq!(row["available"], true);
    let keys: Vec<&String> = row.as_object().expect("object").keys().collect();
    assert_eq!(keys.len(), 6, "{keys:?}");
    assert!(row.get("value").is_none());
    assert!(row.get("created_at_ms").is_none());
}

#[test]
fn list_replies_are_wrapped_in_items() {
    let shaped = super::common::items(&["x", "y"]);
    assert_eq!(shaped, json!({"items": ["x", "y"]}));
    assert_eq!(to_json(&3_u32), json!(3));
}
