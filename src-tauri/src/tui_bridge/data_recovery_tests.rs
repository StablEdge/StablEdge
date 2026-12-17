//! 数据找回族：只认 `data_recovery.` 前缀、能力串字面值、apply 的确认在碰宿主之前核对、
//! inspect 选项的默认与解析。

use serde_json::json;

use super::*;
use crate::tui_bridge::protocol::manage::codes as manage_codes;

const ALL_METHODS: [&str; 4] = [
    methods::RECOVERY_SCAN,
    methods::RECOVERY_INSPECT,
    methods::RECOVERY_APPROVE,
    methods::RECOVERY_APPLY,
];

#[test]
fn own_methods_route_here_and_nowhere_earlier() {
    for method in ALL_METHODS {
        assert!(handles(method), "{method}");
        assert!(!crate::tui_bridge::git::handles(method), "{method}");
        assert!(!crate::tui_bridge::manage::handles(method), "{method}");
        assert!(
            !crate::tui_bridge::account_dispatch::handles(method),
            "{method}"
        );
        assert!(!crate::tui_bridge::oauth::handles(method), "{method}");
        assert!(!crate::tui_bridge::reset_data::handles(method), "{method}");
    }
}

#[test]
fn method_literals_are_pinned() {
    // tui `protocol/account_data.rs` 逐字照抄。
    assert_eq!(
        ALL_METHODS,
        [
            "data_recovery.scan",
            "data_recovery.inspect",
            "data_recovery.approve",
            "data_recovery.apply",
        ]
    );
}

#[test]
fn capability_literal_matches_the_client() {
    assert_eq!(capabilities(), ["data.recovery"]);
}

#[test]
fn apply_needs_confirm_before_touching_the_host() {
    for params in [
        json!({"id": "s1", "plan_hash": "h"}),
        json!({"id": "s1", "plan_hash": "h", "confirm": false}),
    ] {
        let error = precheck(methods::RECOVERY_APPLY, &params).expect_err("apply");
        assert_eq!(error.code, manage_codes::MANAGE_CONFIRM_REQUIRED);
    }
    assert!(precheck(methods::RECOVERY_APPLY, &json!({"confirm": true})).is_ok());
    for method in [
        methods::RECOVERY_SCAN,
        methods::RECOVERY_INSPECT,
        methods::RECOVERY_APPROVE,
    ] {
        assert!(precheck(method, &json!({})).is_ok(), "{method}");
    }
}

#[test]
fn inspect_options_default_to_everything() {
    for params in [
        json!({"id": "/old"}),
        json!({"id": "/old", "options": null}),
    ] {
        let options = inspect_options(&params).expect("default options");
        assert!(options.conversations && options.skills && options.tasks);
        assert!(options.comprehensive);
    }
}

#[test]
fn inspect_options_follow_the_gui_shape() {
    let options = inspect_options(&json!({
        "options": {"conversations": true, "skills": false, "tasks": true},
    }))
    .expect("gui options");
    assert!(options.conversations && options.tasks);
    assert!(!options.skills);
    // `comprehensive` 同图形版：不给按 false。
    assert!(!options.comprehensive);
    for bad in [json!("all"), json!({"conversations": "yes"}), json!([])] {
        let error = inspect_options(&json!({"options": bad})).expect_err("bad options");
        assert_eq!(error.code, codes::BAD_REQUEST);
    }
}
