use super::*;

#[test]
fn groups_keep_fixed_order_and_empty_kinds() {
    let out = groups(Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let kinds_seen: Vec<&str> = out["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["kind"].as_str().unwrap())
        .collect();
    assert_eq!(
        kinds_seen,
        vec![
            kinds::PACK,
            kinds::SKILL,
            kinds::PLUGIN,
            kinds::MCP,
            kinds::CLI
        ]
    );
    assert!(out["groups"][0]["items"].as_array().unwrap().is_empty());
}

#[test]
fn packs_carry_member_count_and_pinned_tag() {
    let packs = json!([
        {"packId": "p1", "name": "写周报", "description": "三件套", "pinned": true, "members": [1, 2, 3]},
        {"packId": "", "name": "坏数据"}
    ]);
    let items = pack_items(&packs);
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["id"], "p1");
    assert_eq!(items[0]["count"], 3);
    assert_eq!(items[0]["tag"], tags::PACK_PINNED);
    assert_eq!(items[0]["available"], true);
    assert!(items[0].get("reason").is_none());
    assert!(pack_items(&Value::Null).is_empty());
}

#[test]
fn skills_skip_broken_rows_and_grey_out_disabled() {
    let skills = json!([
        {"name": "weekly", "custom_name": "周报", "description": "d", "enabled": true, "source": "marketplace"},
        {"name": "off", "enabled": false, "is_builtin": true, "source": "agent"},
        {"name": "broken", "enabled": true, "sync_error": "frontmatter 非法"}
    ]);
    let items = skill_items(&skills);
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["id"], "weekly");
    assert_eq!(items[0]["name"], "周报");
    assert_eq!(
        items[0]["tag"],
        lookup(SKILL_SOURCE_TAGS, "marketplace").unwrap()
    );
    assert_eq!(items[1]["name"], "off");
    assert_eq!(items[1]["available"], false);
    assert_eq!(items[1]["reason"], reasons::SKILL_DISABLED);
    assert_eq!(items[1]["tag"], SKILL_BUILTIN_TAG);
}

#[test]
fn plugins_follow_access_and_status_rules() {
    let worker_skill =
        json!({"name": "a", "workers": [{}], "agent_integration": {"skill_entrypoint": "x"}});
    let records = json!([
        {"plugin_id": "conv", "status": "enabled", "manifest": worker_skill},
        {"plugin_id": "res", "status": "enabled", "manifest":
            {"name": "r", "display_name": "常驻插件", "workers": [{}], "contributions": {"skills": [{}]}}},
        {"plugin_id": "ws", "status": "failed", "manifest": {"name": "w", "workspaces": [{}]}},
        {"plugin_id": "plain", "status": "enabled", "manifest": {"name": "p"}},
        {"plugin_id": "conv", "status": "enabled", "manifest": worker_skill}
    ]);
    let items = plugin_items(&records, &["res".to_owned()]);
    let ids: Vec<&str> = items.iter().map(|i| i["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["conv", "res", "ws"]);
    assert_eq!(items[0]["tag"], tags::PLUGIN_ON_DEMAND);
    assert_eq!(items[0]["name"], "a");
    assert_eq!(items[1]["tag"], tags::PLUGIN_RESIDENT);
    assert_eq!(items[1]["name"], "常驻插件");
    assert_eq!(items[2]["tag"], tags::PLUGIN_WORKSPACE);
    assert_eq!(items[2]["reason"], reasons::PLUGIN_FAILED);
    assert_eq!(
        plugin_status_reason("disabling"),
        Some(reasons::PLUGIN_DISABLED)
    );
    assert_eq!(
        plugin_status_reason("enabling"),
        Some(reasons::PLUGIN_ENABLING)
    );
}

fn server(status: &str, enabled: bool, tools: i64, new_tools: i64) -> Value {
    json!({"id": "s-1", "name": "files", "status": status, "enabled": enabled,
           "toolCount": tools, "newToolCount": new_tools, "description": "文件"})
}

#[test]
fn mcp_server_reason_matches_gui_order() {
    assert_eq!(
        mcp_server_reason(&server("policy_blocked", true, 3, 0)),
        Some(reasons::MCP_POLICY_BLOCKED)
    );
    assert_eq!(
        mcp_server_reason(&server("idle", false, 3, 0)),
        Some(reasons::MCP_DISABLED)
    );
    assert_eq!(
        mcp_server_reason(&server("ready", true, 2, 2)),
        Some(reasons::MCP_NO_TOOLS)
    );
    assert_eq!(mcp_server_reason(&server("faulted", true, 2, 1)), None);
    assert_eq!(
        mcp_server_reason(&server("needs_auth", true, 2, 1)),
        Some(reasons::MCP_NEEDS_AUTH)
    );
}

#[test]
fn mcp_item_lists_tools_with_their_own_reasons() {
    let tools = json!([
        {"name": "read", "canonicalName": "mcp__files__read", "title": "读文件", "enabled": true, "state": "accepted", "approvalState": "ask"},
        {"name": "fresh", "canonicalName": "mcp__files__fresh", "enabled": true, "state": "new", "approvalState": "ask"},
        {"name": "off", "canonicalName": "mcp__files__off", "enabled": false, "state": "accepted", "approvalState": "ask"},
        {"name": "deny", "canonicalName": "mcp__files__deny", "enabled": true, "state": "changed", "approvalState": "blocked"},
        {"name": "gone", "canonicalName": "mcp__files__gone", "enabled": true, "state": "removed"},
        {"name": "nameless", "canonicalName": "", "enabled": true, "state": "accepted"}
    ]);
    let item = mcp_item(&server("backoff", true, 5, 1), &tools).unwrap();
    assert_eq!(item["id"], "files");
    assert_eq!(item["count"], 4);
    assert_eq!(item["tag"], tags::MCP_BACKOFF);
    assert_eq!(item["available"], true);
    let list = item["tools"].as_array().unwrap();
    assert_eq!(list.len(), 4);
    assert_eq!(list[0]["id"], "mcp__files__read");
    assert_eq!(list[0]["name"], "读文件");
    assert_eq!(list[0]["available"], true);
    assert_eq!(list[1]["reason"], reasons::TOOL_PENDING_REVIEW);
    assert_eq!(list[2]["reason"], reasons::TOOL_DISABLED);
    assert_eq!(list[3]["reason"], reasons::MCP_POLICY_BLOCKED);

    // 服务器本身不可用时，工具都带服务器的原因。
    let blocked = mcp_item(&server("untrusted", true, 5, 0), &tools).unwrap();
    assert_eq!(blocked["tools"][0]["reason"], reasons::MCP_UNTRUSTED);
    assert!(mcp_item(&json!({"name": ""}), &Value::Null).is_none());
}

#[test]
fn cli_status_beats_enabled_flag_and_on_demand_is_tagged() {
    let tools = json!([
        {"name": "git", "summary": "版本管理", "enabled": true, "status": "installed"},
        {"name": "gone", "enabled": true, "status": "not_found"},
        {"name": "off", "enabled": false, "status": "installed"},
        {"name": "npx-tool", "enabled": true, "status": "on_demand"}
    ]);
    let items = cli_items(&tools);
    assert_eq!(items[0]["available"], true);
    assert_eq!(items[0]["description"], "版本管理");
    assert_eq!(items[1]["reason"], reasons::CLI_NOT_FOUND);
    assert_eq!(items[2]["reason"], reasons::CLI_DISABLED);
    assert_eq!(items[3]["tag"], tags::CLI_ON_DEMAND);
    assert_eq!(items[3]["available"], true);
}
