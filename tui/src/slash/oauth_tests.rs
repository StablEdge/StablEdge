use super::*;

fn plugins() -> Value {
    json!({"groups": [{"kind": "plugin", "items": [
        {"id": "mail", "needs_oauth": true, "tag": "第三方"},
        {"id": "notes", "needs_oauth": false, "tag": "本地"},
        {"id": "off", "needs_oauth": true, "available": false, "reason": "已停用"},
        {"id": "done", "needs_oauth": true, "oauth_authorized": true, "tag": "第三方"},
    ]}]})
}

fn host(capabilities: Value) -> HostInfo {
    HostInfo::parse(&json!({"host": {"capabilities": capabilities}}))
}

#[test]
fn host_that_can_authorize_offers_an_entry_for_unauthorized_plugins() {
    let caps = parse_capabilities(&plugins(), &host(json!([PLUGIN_OAUTH])));
    assert_eq!(caps[0].note, t!(UNAUTHORIZED_KEY));
    assert!(caps[0].note_muted && caps[0].auth_entry);
    assert_eq!(caps[1].note, "本地");
    assert!(!caps[1].note_muted && !caps[1].auth_entry);
    // 停用的照旧说原因，不给入口。
    assert_eq!(caps[2].note, "已停用");
    assert!(!caps[2].auth_entry);
    assert_eq!(caps[3].note, "第三方");
    assert!(!caps[3].note_muted && !caps[3].auth_entry);
}

#[test]
fn terminal_only_host_marks_plugins_that_need_browser_auth() {
    for info in [HostInfo::default(), host(json!([MCP_OAUTH]))] {
        let caps = parse_capabilities(&plugins(), &info);
        assert_eq!(caps[0].note, t!(NEEDS_BROWSER_AUTH_KEY));
        assert!(caps[0].note_muted && !caps[0].auth_entry);
        assert!(caps[0].available);
        assert_eq!(caps[1].note, "本地");
        assert!(!caps[1].note_muted);
        assert!(caps[2].note_muted);
        assert!(!caps[2].available);
        assert!(caps.iter().all(|c| !c.auth_entry));
    }
}

#[test]
fn cli_entry_needs_a_login_field_and_the_capability() {
    let cli = json!({"groups": [{"kind": "cli", "items": [
        {"id": "gh", "login": "device", "tag": "github"},
        {"id": "aws", "login": "terminal"},
        {"id": "jq"},
        {"id": "off", "login": "device", "available": false, "reason": "没装"},
    ]}]});
    let caps = parse_capabilities(&cli, &host(json!([CLI_LOGIN])));
    assert!(caps[0].auth_entry && caps[1].auth_entry);
    assert_eq!(caps[0].note, t!(NEEDS_LOGIN_KEY));
    assert!(caps[0].note_muted);
    assert!(!caps[2].auth_entry && !caps[3].auth_entry);
    assert_eq!(caps[3].note, "没装");
    // 宿主没报 `cli.login`：照旧。
    let caps = parse_capabilities(&cli, &host(json!([PLUGIN_OAUTH, MCP_OAUTH])));
    assert!(caps.iter().all(|c| !c.auth_entry));
    assert_eq!(caps[0].note, "github");
}

#[test]
fn mcp_entry_follows_the_mcp_capability() {
    let mcp = json!({"groups": [{"kind": "mcp", "items": [{"id": "jira", "needs_oauth": true}]}]});
    assert!(parse_capabilities(&mcp, &host(json!([MCP_OAUTH])))[0].auth_entry);
    let caps = parse_capabilities(&mcp, &host(json!([PLUGIN_OAUTH])));
    assert!(!caps[0].auth_entry);
    assert_eq!(caps[0].note, t!(NEEDS_BROWSER_AUTH_KEY));
}
