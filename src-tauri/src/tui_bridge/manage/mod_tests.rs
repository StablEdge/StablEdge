//! 管理面分派：前缀归属、能力串字面值、确认与参数校验。

use serde_json::json;

use super::*;
use crate::tui_bridge::protocol::manage::codes as manage_codes;

const OWN_METHODS: [&str; 19] = [
    methods::MANAGE_LIST,
    methods::SKILL_SET_ENABLED,
    methods::MCP_GET,
    methods::MCP_SET_ENABLED,
    methods::MCP_TRUST,
    methods::MCP_REVOKE_TRUST,
    methods::MCP_TOOLS_LIST,
    methods::MCP_TOOLS_ACCEPT,
    methods::MCP_TOOL_SET_ENABLED,
    methods::MCP_RESTART,
    methods::MCP_TEST,
    methods::MCP_LOGS,
    methods::MCP_UPSERT,
    methods::MCP_DELETE,
    methods::MCP_SECRET_SET,
    methods::MCP_SECRET_DELETE,
    methods::CLI_SET_ENABLED,
    methods::CLI_REDETECT,
    methods::CLI_DETAIL,
];

#[test]
fn own_methods_route_here_and_not_to_oauth() {
    for method in OWN_METHODS {
        assert!(handles(method), "{method}");
        assert!(!crate::tui_bridge::oauth::handles(method), "{method}");
        assert!(!has_prefix(method, connect::METHOD_PREFIXES), "{method}");
        assert!(!has_prefix(method, sync::METHOD_PREFIXES), "{method}");
    }
}

#[test]
fn oauth_methods_keep_going_to_the_oauth_dispatch() {
    // 连接分派先问授权那一支：这些前缀虽然也以 `mcp.` / `cli.` 开头，但不会走到这里。
    for method in ["mcp.oauth.begin", "cli.login.start", "plugin.oauth.status"] {
        assert!(crate::tui_bridge::oauth::handles(method), "{method}");
    }
}

#[test]
fn unrelated_methods_are_not_claimed() {
    for method in ["threads.list", "manager", "skills.list", "mcpx.get"] {
        assert!(!handles(method), "{method}");
    }
}

#[test]
fn own_capability_literals_match_the_client() {
    // tui `protocol/host_info.rs` 的常量逐字照抄；两边各有一条单测钉住。
    let listed = capabilities();
    assert_eq!(
        listed[..OWN_CAPABILITIES.len()],
        [
            "manage.list",
            "skill.manage",
            "mcp.manage",
            "mcp.config",
            "cli.manage",
            "cli.login.setup",
            "cli.catalog",
        ]
    );
}

#[test]
fn destructive_calls_need_an_explicit_confirm() {
    for params in [
        json!({}),
        json!({"confirm": false}),
        json!({"confirm": "yes"}),
    ] {
        let error = require_confirm(&params).expect_err("not confirmed");
        assert_eq!(error.code, manage_codes::MANAGE_CONFIRM_REQUIRED);
        assert_eq!(
            error.detail.message_key.as_deref(),
            Some(text_keys::CONFIRM_REQUIRED)
        );
    }
    assert!(require_confirm(&json!({"confirm": true})).is_ok());
}

#[test]
fn enabled_must_be_a_boolean() {
    assert!(enabled_param(&json!({"enabled": true})).expect("bool"));
    assert!(!enabled_param(&json!({"enabled": false})).expect("bool"));
    for params in [json!({}), json!({"enabled": "true"}), json!({"enabled": 1})] {
        let error = enabled_param(&params).expect_err("not a bool");
        assert_eq!(error.code, codes::BAD_REQUEST);
        assert_eq!(error.detail.message_key.as_deref(), Some(BAD_PARAM));
    }
}

#[test]
fn unknown_methods_in_own_prefixes_are_unsupported() {
    let error = unsupported("mcp.nope");
    assert_eq!(error.code, codes::UNKNOWN_METHOD);
}

#[test]
fn new_codes_are_bridge_codes() {
    for code in [
        manage_codes::MANAGE_CONFIRM_REQUIRED,
        manage_codes::CLI_SETUP_UNAVAILABLE,
    ] {
        assert!(code.starts_with("TUI_BRIDGE_"), "{code}");
    }
    assert_eq!(events::MANAGE_CHANGED, "manage_changed");
}
