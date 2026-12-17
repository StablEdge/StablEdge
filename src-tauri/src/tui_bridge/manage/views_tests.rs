//! 项视图：各类整形、按状态算动作、不可用原因键，以及 `kind` 参数校验。

use serde_json::{json, Value};

use super::*;
use crate::tui_bridge::mode::keys::BAD_PARAM;
use crate::tui_bridge::protocol::codes;

fn action_list(item: &Value) -> Vec<&str> {
    item["actions"]
        .as_array()
        .expect("actions")
        .iter()
        .map(|a| a.as_str().expect("action name"))
        .collect()
}

#[test]
fn skill_rows_toggle_and_fall_back_to_the_id_for_the_name() {
    let on = skill_item(&json!({"name": "writer", "enabled": true, "source": "builtin"}));
    assert_eq!(on["kind"], kinds::SKILL);
    assert_eq!(on["id"], "writer");
    assert_eq!(on["name"], "writer");
    assert_eq!(on["state"], STATE_ENABLED);
    assert_eq!(action_list(&on), [actions::DISABLE]);
    assert_eq!(on["source"], "builtin");
    assert!(on.get("state_key").is_none());
    assert!(on.get("version").is_none());

    let off = skill_item(&json!({"name": "writer", "custom_name": "写作", "enabled": false}));
    assert_eq!(off["name"], "写作");
    assert_eq!(off["state"], STATE_DISABLED);
    assert_eq!(action_list(&off), [actions::ENABLE]);
    assert_eq!(off["state_key"], reasons::SKILL_DISABLED);
    assert!(off["state_text"].as_str().is_some_and(|t| !t.is_empty()));
}

#[test]
fn plugin_items_are_read_only() {
    let cases = [
        (PLUGIN_ENABLED, None, true),
        (PLUGIN_ENABLING, Some(reasons::PLUGIN_ENABLING), false),
        (PLUGIN_FAILED, Some(reasons::PLUGIN_FAILED), false),
        ("stopped", Some(reasons::PLUGIN_DISABLED), false),
    ];
    for (status, key, enabled) in cases {
        let item = plugin_item(&json!({
            "plugin_id": "p1",
            "status": status,
            "manifest": {"name": "raw", "display_name": "显示名", "version": "1.2.0"},
        }));
        assert_eq!(item["kind"], kinds::PLUGIN, "{status}");
        assert_eq!(item["name"], "显示名", "{status}");
        assert_eq!(item["enabled"], enabled, "{status}");
        assert_eq!(item["state_key"].as_str(), key, "{status}");
        assert!(action_list(&item).is_empty(), "{status}");
        assert_eq!(item["version"], "1.2.0", "{status}");
    }
    let bare =
        plugin_item(&json!({"plugin_id": "p2", "status": "enabled", "manifest": {"name": "raw"}}));
    assert_eq!(bare["name"], "raw");
}

fn server(status: &str, enabled: bool, new_tools: i64) -> Value {
    json!({
        "id": "srv-1",
        "name": "files",
        "status": status,
        "enabled": enabled,
        "toolCount": 3,
        "newToolCount": new_tools,
        "changedToolCount": 0,
        "transport": "stdio",
        "tier": "",
    })
}

#[test]
fn mcp_actions_follow_the_server_state() {
    let ready = mcp_item(&server("ready", true, 0));
    assert_eq!(
        action_list(&ready),
        [
            actions::DISABLE,
            actions::REVOKE_TRUST,
            actions::TOOLS,
            actions::RESTART,
            actions::TEST,
            actions::LOGS,
            actions::EDIT,
            actions::SECRETS,
            actions::DELETE,
        ]
    );
    assert_eq!(ready["tags"], json!(["stdio"]));
    assert!(ready.get("state_key").is_none());

    let untrusted = mcp_item(&server(MCP_UNTRUSTED, true, 0));
    let untrusted = action_list(&untrusted);
    assert!(untrusted.contains(&actions::TRUST));
    assert!(!untrusted.contains(&actions::REVOKE_TRUST));

    let auth = mcp_item(&server(MCP_NEEDS_AUTH, true, 0));
    let auth = action_list(&auth);
    assert!(auth.contains(&actions::AUTH));

    let pending = mcp_item(&server("ready", true, 2));
    let pending = action_list(&pending);
    assert!(pending.contains(&actions::REVIEW_TOOLS));

    let off = mcp_item(&server("disabled", false, 0));
    let off_actions = action_list(&off);
    assert_eq!(off_actions[0], actions::ENABLE);
    assert!(!off_actions.contains(&actions::RESTART));
    assert_eq!(off["state_key"], reasons::MCP_DISABLED);
}

#[test]
fn mcp_states_without_trust_do_not_offer_revoke() {
    for status in MCP_NO_REVOKE {
        let item = mcp_item(&server(status, true, 0));
        let list = action_list(&item);
        assert!(!list.contains(&actions::REVOKE_TRUST), "{status}");
    }
}

#[test]
fn cli_items_carry_login_and_setup_flags() {
    let entry = json!({"name": "tool", "status": "ready", "enabled": true, "summary": "一个工具", "version": "2.0"});
    let plain = cli_item(&entry, false, false);
    assert_eq!(plain["kind"], kinds::CLI);
    assert_eq!(plain["description"], "一个工具");
    assert_eq!(plain["setup"], false);
    assert_eq!(plain["version"], "2.0");
    assert_eq!(
        action_list(&plain),
        [actions::DISABLE, actions::REDETECT, actions::DETAIL]
    );
    assert!(plain.get("state_key").is_none());

    let full = cli_item(&entry, true, true);
    assert_eq!(full["setup"], true);
    let list = action_list(&full);
    assert!(list.contains(&actions::LOGIN));
    assert!(list.contains(&actions::SETUP_LOGIN));
}

#[test]
fn cli_state_keys() {
    let cases = [
        (CLI_NOT_FOUND, true, Some(reasons::CLI_NOT_FOUND)),
        (CLI_ERROR, true, Some(reasons::CLI_ERROR)),
        ("ready", false, Some(reasons::CLI_DISABLED)),
        ("ready", true, None),
    ];
    for (status, enabled, key) in cases {
        let item = cli_item(
            &json!({"name": "tool", "status": status, "enabled": enabled}),
            false,
            false,
        );
        assert_eq!(item["state_key"].as_str(), key, "{status}/{enabled}");
    }
}

#[test]
fn kind_filter_accepts_known_kinds_only() {
    assert_eq!(wanted(&json!({})).expect("all").len(), 4);
    assert_eq!(wanted(&json!({"kind": "mcp"})).expect("one"), [kinds::MCP]);
    for params in [json!({"kind": "pack"}), json!({"kind": "nope"})] {
        let error = wanted(&params).expect_err("bad kind");
        assert_eq!(error.code, codes::BAD_REQUEST);
        assert_eq!(error.detail.message_key.as_deref(), Some(BAD_PARAM));
    }
}

#[test]
fn a_failed_kind_lists_as_empty() {
    let failed: crate::commands::error::CommandResult<Vec<u8>> = Err(
        crate::commands::error::SerializableError::new("TEST_LIST_FAILED", "boom"),
    );
    assert!(rows(&or_empty(kinds::SKILL, failed)).is_empty());
    assert_eq!(rows(&or_empty(kinds::SKILL, Ok(vec![1u8, 2]))).len(), 2);
}
