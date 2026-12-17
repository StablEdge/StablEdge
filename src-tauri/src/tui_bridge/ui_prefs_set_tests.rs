use serde_json::json;

use super::*;

fn bad_name(error: &BridgeError) -> Option<&str> {
    error
        .detail
        .params
        .iter()
        .find(|(name, _)| name == "name")
        .map(|(_, value)| value.as_str())
}

#[test]
fn only_the_whitelisted_key_maps_to_the_preference() {
    assert_eq!(
        pref_key("expand_process_folds"),
        Some("chat.expandProcessFolds")
    );
    for bad in [
        "",
        "chat.expandProcessFolds",
        "ui.locale",
        "EXPAND_PROCESS_FOLDS",
        "expand_process_folds ",
    ] {
        assert_eq!(pref_key(bad), None, "{bad:?}");
    }
}

#[test]
fn boolean_values_are_accepted_for_the_whitelisted_key() {
    let on = parse(&json!({ "key": "expand_process_folds", "value": true })).unwrap();
    assert_eq!(on, ("chat.expandProcessFolds", true));
    let off = parse(&json!({ "key": "expand_process_folds", "value": false })).unwrap();
    assert_eq!(off, ("chat.expandProcessFolds", false));
}

#[test]
fn unknown_key_is_a_bad_request_naming_key() {
    for params in [
        json!({ "key": "ui.locale", "value": true }),
        json!({ "value": true }),
        json!({ "key": 1, "value": true }),
    ] {
        let error = parse(&params).unwrap_err();
        assert_eq!(error.code, codes::BAD_REQUEST);
        assert_eq!(
            error.detail.message_key.as_deref(),
            Some(super::super::mode::keys::BAD_PARAM)
        );
        assert_eq!(bad_name(&error), Some("key"), "{params}");
    }
}

#[test]
fn non_boolean_value_is_a_bad_request_naming_value() {
    for value in [json!("1"), json!(1), json!(null), json!("true")] {
        let error = parse(&json!({ "key": "expand_process_folds", "value": value })).unwrap_err();
        assert_eq!(error.code, codes::BAD_REQUEST);
        assert_eq!(bad_name(&error), Some("value"), "{value}");
    }
    let missing = parse(&json!({ "key": "expand_process_folds" })).unwrap_err();
    assert_eq!(bad_name(&missing), Some("value"));
}

#[test]
fn bad_params_are_rejected_before_touching_host_state() {
    // 参数不对时不签令牌、不写库：单测进程里宿主状态没就绪也照样回 BAD_REQUEST。
    let error = set(&json!({ "key": "nope", "value": true })).unwrap_err();
    assert_eq!(error.code, codes::BAD_REQUEST);
}
