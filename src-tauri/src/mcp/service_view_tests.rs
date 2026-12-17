use super::*;
use crate::mcp::catalog::tests::{add_server, conn, tool};
use serde_json::json;

#[test]
fn summary_status_priority() {
    let mut db = conn();
    add_server(&mut db, "s1", "files", &[tool("read", "Read", json!({}))]);
    let record = store::require(&db, "s1").unwrap();
    let runtime = RuntimeStates::new();
    let ready = summary(&db, &record, &McpPolicy::default(), &runtime).unwrap();
    assert_eq!(ready.status, McpServerStatus::Idle);
    assert_eq!(ready.tool_count, 1);
    let blocked = summary(&db, &record, &McpPolicy::locked(), &runtime).unwrap();
    assert_eq!(blocked.status, McpServerStatus::PolicyBlocked);
    assert!(blocked.policy_rule.is_some());
    let mut disabled = record.clone();
    disabled.enabled = false;
    assert_eq!(
        summary(&db, &disabled, &McpPolicy::locked(), &runtime)
            .unwrap()
            .status,
        McpServerStatus::Disabled
    );
    let mut untrusted = record;
    untrusted.launch_fingerprint = Some("other".into());
    assert_eq!(
        summary(&db, &untrusted, &McpPolicy::default(), &runtime)
            .unwrap()
            .status,
        McpServerStatus::Untrusted
    );
}

/// 列表页一次聚合查出的计数，拼出的摘要与逐个 `summary` 的结果相同（含没有快照的服务器）。
#[test]
fn bulk_counts_give_the_same_summary_as_per_server_counts() {
    let mut db = conn();
    let tools = [
        tool("read", "Read", json!({})),
        tool("write", "Write", json!({})),
    ];
    add_server(&mut db, "s1", "files", &tools);
    add_server(&mut db, "s2", "web", &[]);
    let (policy, runtime) = (McpPolicy::default(), RuntimeStates::new());
    let counts = snapshot::counts_by_server(&db).unwrap();
    let records = store::list(&db).unwrap();
    assert_eq!(records.len(), 2);
    for record in &records {
        let tools = counts.get(&record.id).copied().unwrap_or_default();
        let bulk = summary_with(&db, record, &policy, &runtime, tools).unwrap();
        assert_eq!(bulk, summary(&db, record, &policy, &runtime).unwrap());
    }
    assert_eq!(counts.get("s1").map(|c| c.total), Some(2));
}

#[test]
fn diagnostics_config_hides_credentials() {
    let mut draft = crate::mcp::types::McpServerDraft::named("gh");
    draft.env.insert("GITHUB_TOKEN".into(), "ghp_plain".into());
    draft
        .env
        .insert("REF".into(), "${secret:mcp/gh/KEY}".into());
    draft.env.insert("LOG_LEVEL".into(), "debug".into());
    let record = McpServerRecord {
        id: "s".into(),
        draft,
        enabled: true,
        source: "manual".into(),
        launch_fingerprint: None,
        protocol_hint: None,
        server_info: None,
        created_at_ms: 0,
        updated_at_ms: 0,
    };
    let value = redacted_draft(&record);
    assert_eq!(value["env"]["GITHUB_TOKEN"], REDACTED_PLACEHOLDER);
    assert_eq!(value["env"]["REF"], REDACTED_PLACEHOLDER);
    assert_eq!(value["env"]["LOG_LEVEL"], "debug");
    let card = trust_card(&record, &SearchPath::default());
    assert_eq!(card.env_names.len(), 3);
    assert!(!serde_json::to_string(&card).unwrap().contains("ghp_plain"));
}

#[test]
fn remote_trust_card_lists_url_header_names_and_risks() {
    let mut draft = crate::mcp::types::McpServerDraft::named("api");
    draft.transport = "http".into();
    draft.url = Some("http://localhost:8931/mcp?team=a".into());
    draft.headers.insert(
        "Authorization".into(),
        "${secret:mcp/api/header:authorization}".into(),
    );
    draft.no_system_proxy = true;
    let record = McpServerRecord {
        id: "r".into(),
        draft,
        enabled: false,
        source: "import".into(),
        launch_fingerprint: None,
        protocol_hint: None,
        server_info: None,
        created_at_ms: 0,
        updated_at_ms: 0,
    };
    let card = trust_card(&record, &SearchPath::default());
    assert_eq!(
        card.url.as_deref(),
        Some("http://localhost:8931/mcp?team=a")
    );
    assert_eq!(card.header_names, vec!["Authorization".to_owned()]);
    assert!(card.resolved_command.is_none());
    assert!(card.no_system_proxy);
    assert_eq!(card.warning_key, TRUST_WARNING_KEY_REMOTE);
    let kinds: Vec<&str> = card.dangers.iter().map(|d| d.kind.as_str()).collect();
    assert!(kinds.contains(&"remote_http_loopback"));
    assert!(kinds.contains(&"remote_non_443_port"));
    assert!(kinds.contains(&"remote_no_system_proxy"));
    assert!(kinds.contains(&"remote_url_query"));
}
