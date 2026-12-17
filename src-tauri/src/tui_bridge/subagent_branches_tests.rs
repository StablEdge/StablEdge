//! 子代理分支族：只认三个精确前缀、确认在碰宿主之前核对、能力串字面值、应用选项解析。

use serde_json::json;

use super::*;
use crate::tui_bridge::protocol::manage::codes as manage_codes;

const ALL_METHODS: [&str; 6] = [
    methods::BRANCH_LIST,
    methods::BRANCH_DIFF,
    methods::BRANCH_MERGE,
    methods::BRANCH_DELETE,
    methods::INTEGRATION_APPLY,
    methods::REPORT_SAVE,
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
    }
}

#[test]
fn other_subagent_prefixes_are_left_alone() {
    // 沙箱用量、影子孤儿等归别的支，这里不抢 `subagent.` 整段。
    for method in [
        "subagent.sandbox.usage",
        "subagent.shadow_orphans.scan",
        "subagent.branches",
        "sandbox.clear",
    ] {
        assert!(!handles(method), "{method}");
    }
}

#[test]
fn capability_literals_match_the_client() {
    // tui `protocol/host_info.rs` 的常量逐字照抄；两边各有一条单测钉住。
    assert_eq!(
        capabilities(),
        ["subagent.branches", "subagent.report_save"]
    );
    assert_eq!(events::BRANCHES_CHANGED, "subagent.branches_changed");
}

#[test]
fn destructive_methods_need_confirm_before_touching_the_host() {
    for method in CONFIRM_METHODS {
        for params in [
            json!({"thread_id": "t1", "name": "a"}),
            json!({"thread_id": "t1", "name": "a", "confirm": false}),
        ] {
            let error = precheck(method, &params).expect_err(method);
            assert_eq!(
                error.code,
                manage_codes::MANAGE_CONFIRM_REQUIRED,
                "{method}"
            );
        }
        assert!(precheck(method, &json!({"confirm": true})).is_ok());
    }
    for method in [
        methods::BRANCH_LIST,
        methods::BRANCH_DIFF,
        methods::REPORT_SAVE,
    ] {
        assert!(precheck(method, &json!({})).is_ok(), "{method}");
    }
}

#[test]
fn apply_input_follows_the_gui_parameters() {
    let input = apply_input(&json!({
        "thread_id": "t1",
        "target_branch_override": true,
        "target_root": " /repo ",
        "repo_key": "   ",
    }));
    assert!(input.target_branch_override);
    assert_eq!(input.target_root.as_deref(), Some("/repo"));
    assert_eq!(input.repo_key, None);
    let defaults = apply_input(&json!({"thread_id": "t1"}));
    assert!(!defaults.target_branch_override);
    assert!(defaults.target_root.is_none());
}
