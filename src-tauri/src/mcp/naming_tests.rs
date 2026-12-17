use super::*;

#[test]
fn server_name_rules() {
    assert!(validate_server_name("github").is_ok());
    assert!(validate_server_name("a1_b-c").is_ok());
    assert!(validate_server_name("Github").is_err());
    assert!(validate_server_name("-x").is_err());
    assert!(validate_server_name("").is_err());
    assert!(validate_server_name(&"a".repeat(33)).is_err());
    assert!(validate_server_name(&"a".repeat(32)).is_ok());
    for reserved in ["mcp", "mcpx", "se_tool", "stabledge-x"] {
        assert!(validate_server_name(reserved).is_err(), "{reserved}");
    }
}

#[test]
fn server_name_normalization() {
    assert_eq!(
        normalize_server_name("My Server.v2", "server"),
        "my_server_v2"
    );
    assert_eq!(normalize_server_name("__x", "server"), "x");
    assert_eq!(normalize_server_name("mcp-tools", "server"), "x-mcp-tools");
    assert_eq!(normalize_server_name("中文", "server"), "server");
    assert_eq!(normalize_server_name(&"b".repeat(40), "s").len(), 32);
}

#[test]
fn unique_name_appends_suffix() {
    let taken: HashSet<String> = ["git".to_string(), "git-2".to_string()].into();
    assert_eq!(unique_server_name("git", &taken).as_deref(), Some("git-3"));
    assert_eq!(unique_server_name("new", &taken).as_deref(), Some("new"));
}

#[test]
fn tool_names_are_sanitized_without_collapsing() {
    assert_eq!(
        canonical_tool_name("gh", "create.issue"),
        "mcp__gh__create_issue"
    );
    assert_eq!(canonical_tool_name("gh", "a..b"), "mcp__gh__a__b");
}

#[test]
fn long_tool_names_are_hashed_deterministically() {
    let tool = "x".repeat(80);
    let first = canonical_tool_name("server", &tool);
    let second = canonical_tool_name("server", &tool);
    assert_eq!(first, second);
    assert_eq!(
        first.len(),
        TOOL_NAME_TRUNCATE_CHARS + 1 + TOOL_NAME_HASH_HEX_CHARS
    );
    assert!(first.len() <= TOOL_NAME_MAX_CHARS);
    assert_ne!(first, canonical_tool_name("other", &tool));
}

#[test]
fn collisions_get_distinct_stable_hash_names() {
    let tools = vec!["a.b".to_string(), "a_b".to_string(), "c".to_string()];
    let map = canonical_tool_map("s", &tools);
    assert_eq!(map.len(), 3);
    assert_eq!(map.get("mcp__s__c").map(String::as_str), Some("c"));
    let reversed: Vec<String> = tools.iter().rev().cloned().collect();
    assert_eq!(map, canonical_tool_map("s", &reversed));
    assert!(!map.contains_key("mcp__s__a_b"));
}

#[test]
fn split_canonical_names() {
    assert_eq!(split_canonical("mcp__gh__x"), Some(("gh", "x")));
    assert_eq!(split_canonical("mcp__gh__a__b"), Some(("gh", "a__b")));
    assert_eq!(split_canonical("terminal"), None);
    assert_eq!(split_canonical("mcp____x"), None);
}
