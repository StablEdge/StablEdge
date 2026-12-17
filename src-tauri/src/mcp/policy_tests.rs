use super::*;
use serde_json::json;
use std::path::PathBuf;

fn stdio<'a>(command: &'a str, resolved: Option<&'a Path>, args: &'a [String]) -> LaunchFacts<'a> {
    LaunchFacts {
        transport: "stdio",
        tier: "unrestricted",
        command,
        resolved,
        args,
        url: None,
    }
}

fn args(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_owned()).collect()
}

#[test]
fn default_allows_everything() {
    let policy = McpPolicy::default();
    let a = args(&["-y", "pkg"]);
    assert!(policy.check_server(&stdio("npx", None, &a)).is_ok());
}

#[test]
fn unset_allow_vs_empty_allow() {
    let a = args(&["-y", "pkg"]);
    let unset = McpPolicy::parse(&json!({"mcp": {}})).unwrap();
    assert!(unset.allow.is_none());
    assert!(unset.check_server(&stdio("npx", None, &a)).is_ok());
    let empty = McpPolicy::parse(&json!({"mcp": {"allow": []}})).unwrap();
    assert_eq!(empty.allow, Some(vec![]));
    assert_eq!(
        empty.check_server(&stdio("npx", None, &a)),
        Err(POLICY_RULE_ALLOW)
    );
}

#[test]
fn command_array_matches_elementwise_with_wildcards() {
    let policy = McpPolicy::parse(&json!({
        "allow": [{"command": ["npx", "-y", "@modelcontextprotocol/server-*"]}]
    }))
    .unwrap();
    let ok = args(&["-y", "@modelcontextprotocol/server-filesystem"]);
    assert!(policy.check_server(&stdio("npx", None, &ok)).is_ok());
    let extra = args(&["-y", "@modelcontextprotocol/server-filesystem", "C:/"]);
    assert_eq!(
        policy.check_server(&stdio("npx", None, &extra)),
        Err(POLICY_RULE_ALLOW)
    );
    let other = args(&["-y", "evil-server"]);
    assert_eq!(
        policy.check_server(&stdio("npx", None, &other)),
        Err(POLICY_RULE_ALLOW)
    );
    let resolved = PathBuf::from("C:/Program Files/nodejs/npx.cmd");
    assert!(
        policy
            .check_server(&stdio("C:/x/npx.cmd", Some(&resolved), &ok))
            .is_ok(),
        "stem matches"
    );
}

#[test]
fn deny_wins_over_allow() {
    let policy = McpPolicy::parse(&json!({
        "allow": [{"command": ["*"]}, {"command": ["*", "*"]}],
        "deny": [{"command": ["uvx", "bad*"]}]
    }))
    .unwrap();
    let bad = args(&["bad-server"]);
    assert_eq!(
        policy.check_server(&stdio("uvx", None, &bad)),
        Err(POLICY_RULE_DENY)
    );
    let good = args(&["good"]);
    assert!(policy.check_server(&stdio("uvx", None, &good)).is_ok());
}

#[test]
fn url_entries_only_match_remote_servers() {
    let policy =
        McpPolicy::parse(&json!({"allow": [{"url": "https://*.example.com/mcp"}]})).unwrap();
    let remote = LaunchFacts {
        transport: "http",
        tier: "unrestricted",
        command: "",
        resolved: None,
        args: &[],
        url: Some("HTTPS://api.Example.com/mcp#frag"),
    };
    assert!(policy.check_server(&remote).is_ok());
    let wrong = LaunchFacts {
        url: Some("https://example.org/mcp"),
        ..remote
    };
    assert_eq!(policy.check_server(&wrong), Err(POLICY_RULE_ALLOW));
    let a = args(&[]);
    assert_eq!(
        policy.check_server(&stdio("npx", None, &a)),
        Err(POLICY_RULE_ALLOW),
        "no name-only allow"
    );
}

#[test]
fn switches_and_tiers() {
    let a = args(&[]);
    let off = McpPolicy::parse(&json!({"enabled": false})).unwrap();
    assert_eq!(
        off.check_server(&stdio("x", None, &a)),
        Err(POLICY_RULE_DISABLED)
    );
    let managed_only = McpPolicy::parse(&json!({"allowUserServers": false})).unwrap();
    assert_eq!(
        managed_only.check_server(&stdio("x", None, &a)),
        Err(POLICY_RULE_USER_SERVERS)
    );
    let sandbox_only = McpPolicy::parse(&json!({"allowedTiers": ["sandbox"]})).unwrap();
    assert_eq!(
        sandbox_only.check_server(&stdio("x", None, &a)),
        Err(POLICY_RULE_TIER)
    );
}

#[test]
fn type_constraints_reject_bad_policies() {
    assert!(McpPolicy::parse(&json!({"enabled": "yes"})).is_err());
    assert!(McpPolicy::parse(&json!({"allow": [{"command": "npx"}]})).is_err());
    assert!(McpPolicy::parse(&json!({"allow": [{"command": []}]})).is_err());
    assert!(McpPolicy::parse(&json!({"allow": [{"command": [1]}]})).is_err());
    assert!(McpPolicy::parse(&json!({"allow": [{"url": "a", "command": ["b"]}]})).is_err());
    assert!(McpPolicy::parse(&json!({"allow": [{"name": "github"}]})).is_err());
    assert!(McpPolicy::parse(&json!({"toolRules": {"mcp__a__b": "maybe"}})).is_err());
}

#[test]
fn tool_rules_precedence() {
    let policy = McpPolicy::parse(&json!({"toolRules": {
        "mcp__wiki__delete_page": "blocked",
        "mcp__wiki__*": "ask",
        "mcp__*": "allow"
    }}))
    .unwrap();
    assert_eq!(
        policy.tool_rule("mcp__wiki__delete_page", "wiki"),
        Some(RuleKind::Deny)
    );
    assert_eq!(
        policy.tool_rule("mcp__wiki__read", "wiki"),
        Some(RuleKind::Ask)
    );
    assert_eq!(policy.tool_rule("mcp__gh__x", "gh"), Some(RuleKind::Allow));
}

#[test]
fn glob_basics() {
    assert!(glob_match("*", ""));
    assert!(glob_match("a*c", "abbbc"));
    assert!(glob_match("server-*", "server-"));
    assert!(!glob_match("a*c", "abd"));
    assert!(!glob_match("npx", "npx2"));
}

#[test]
fn cache_round_trip_and_fail_closed() {
    let conn = Connection::open_in_memory().unwrap();
    crate::storage::db::mcp_schema::create_for_tests(&conn).unwrap();
    assert_eq!(load(&conn).unwrap(), McpPolicy::default());
    conn.execute(
        "INSERT INTO mcp_policy_cache (id, policy_json, signature, fetched_at_ms) VALUES (?1, ?2, NULL, 1)",
        params![POLICY_CACHE_ID, r#"{"mcp":{"allowPersistentApproval":false}}"#],
    )
    .unwrap();
    let cached = load(&conn).unwrap();
    assert!(cached.enabled && !cached.allow_persistent_approval);
    conn.execute(
        "UPDATE mcp_policy_cache SET policy_json = ?1",
        params![r#"{"mcp":{"enabled":1}}"#],
    )
    .unwrap();
    assert!(!load(&conn).unwrap().enabled, "type mismatch fails closed");
    conn.execute("UPDATE mcp_policy_cache SET policy_json = 'not json'", [])
        .unwrap();
    assert!(!load(&conn).unwrap().enabled);
}
