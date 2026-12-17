use serde_json::json;

use super::*;
use crate::commands::error::SerializableErrorDetails;

#[test]
fn flag_defaults_to_false_and_rejects_non_bool() {
    assert_eq!(flag(&json!({}), params::CONFIRM), Ok(false));
    assert_eq!(
        flag(&json!({ "confirm": null }), params::CONFIRM),
        Ok(false)
    );
    assert_eq!(flag(&json!({ "confirm": true }), params::CONFIRM), Ok(true));
    let error = flag(&json!({ "confirm": "true" }), params::CONFIRM).unwrap_err();
    assert_eq!(error.code, codes::BAD_REQUEST);
}

#[test]
fn required_bool_must_be_present() {
    assert_eq!(
        required_bool(&json!({ "purge_data": false }), params::PURGE_DATA),
        Ok(false)
    );
    let missing = required_bool(&json!({}), params::PURGE_DATA).unwrap_err();
    assert_eq!(missing.code, codes::BAD_REQUEST);
    let wrong = required_bool(&json!({ "purge_data": 1 }), params::PURGE_DATA).unwrap_err();
    assert_eq!(wrong.code, codes::BAD_REQUEST);
}

#[test]
fn permission_defaults_to_minimum_and_parses_wire_values() {
    assert_eq!(permission(&json!({})), Ok(RemotePermission::default()));
    assert_eq!(
        permission(&json!({ "permission": "full" })),
        Ok(RemotePermission::Full)
    );
    let error = permission(&json!({ "permission": "root" })).unwrap_err();
    assert_eq!(error.code, codes::BAD_REQUEST);
}

#[test]
fn require_confirm_accepts_only_boolean_true() {
    assert!(require_confirm(&json!({ "confirm": true })).is_ok());
    for input in [
        json!({}),
        json!({ "confirm": false }),
        json!({ "confirm": "true" }),
        json!({ "confirm": 1 }),
    ] {
        let error = require_confirm(&input).unwrap_err();
        assert_eq!(error.code, manage::codes::MANAGE_CONFIRM_REQUIRED);
        assert_eq!(
            error.detail.extra.get(fields::FIELD),
            Some(&json!(params::CONFIRM))
        );
    }
}

#[test]
fn confirm_required_names_the_missing_field() {
    let error = confirm_required(params::DEVELOPER_MODE);
    assert_eq!(error.code, manage::codes::MANAGE_CONFIRM_REQUIRED);
    assert_eq!(
        error.detail.message_key.as_deref(),
        Some(keys::CONFIRM_REQUIRED)
    );
    assert_eq!(
        error.detail.extra.get(fields::FIELD),
        Some(&json!(params::DEVELOPER_MODE))
    );
}

#[test]
fn provider_parses_slugs_and_rejects_unknown() {
    for each in ConnectorProvider::ALL {
        let input = json!({ "provider": each.slug() });
        assert_eq!(provider(&input), Ok(each));
    }
    assert_eq!(optional_provider(&json!({})), Ok(None));
    let unknown = provider(&json!({ "provider": "carrier-pigeon" })).unwrap_err();
    assert_eq!(unknown.code, codes::BAD_REQUEST);
    let missing = provider(&json!({})).unwrap_err();
    assert_eq!(missing.code, codes::BAD_REQUEST);
}

#[test]
fn host_error_keeps_code_and_carries_conflicts() {
    let details = SerializableErrorDetails {
        conflicting_plugin_ids: Some(vec!["a".to_owned(), "b".to_owned()]),
        ..Default::default()
    };
    let error = SerializableError::new("PLUGIN_TOPBAR_CONFLICT", "occupied").with_details(details);
    let bridged = host_error(error);
    assert_eq!(bridged.code, "PLUGIN_TOPBAR_CONFLICT");
    assert_eq!(
        bridged.detail.extra.get(fields::CONFLICTS),
        Some(&json!(["a", "b"]))
    );
}

#[test]
fn host_error_without_details_has_no_conflicts() {
    let bridged = host_error(SerializableError::new("PLUGIN_NOT_FOUND", "missing"));
    assert_eq!(bridged.code, "PLUGIN_NOT_FOUND");
    assert!(!bridged.detail.extra.contains_key(fields::CONFLICTS));
}
