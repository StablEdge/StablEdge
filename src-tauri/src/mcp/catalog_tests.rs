use super::*;
use crate::mcp::types::{McpServerDraft, McpServerInfo};
use serde_json::json;

pub(crate) fn conn() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    crate::storage::db::mcp_schema::create_for_tests(&conn).unwrap();
    conn
}

pub(crate) fn tool(name: &str, description: &str, annotations: Value) -> ToolDef {
    ToolDef {
        name: name.into(),
        title: None,
        description: Some(description.into()),
        input_schema: json!({"type": "object", "properties": {"path": {"type": "string"}}}),
        output_schema: None,
        annotations,
        meta: None,
    }
}

/// 写入一个已启用、已信任的服务器，并以 `tools` 作为首次快照（全部确认）。
pub(crate) fn add_server(conn: &mut Connection, id: &str, name: &str, tools: &[ToolDef]) {
    let mut draft = McpServerDraft::named(name);
    draft.command = Some("node".into());
    let record = McpServerRecord {
        id: id.into(),
        draft,
        enabled: true,
        source: "manual".into(),
        launch_fingerprint: Some(format!("fp-{id}")),
        protocol_hint: None,
        server_info: Some(McpServerInfo {
            title: Some(format!("{name} title")),
            instructions: Some("Use carefully. Second sentence.".into()),
            ..McpServerInfo::default()
        }),
        created_at_ms: 1,
        updated_at_ms: 1,
    };
    store::insert(conn, &record).unwrap();
    trust::trust(conn, id, &format!("fp-{id}"), None, 1).unwrap();
    snapshot::sync(conn, id, tools, false, 1).unwrap();
}

#[test]
fn only_trusted_enabled_accepted_tools_are_listed() {
    let mut conn = conn();
    add_server(
        &mut conn,
        "s1",
        "files",
        &[tool("read", "Read a file", json!({"readOnlyHint": true}))],
    );
    add_server(&mut conn, "s2", "untrusted", &[tool("x", "x", json!({}))]);
    trust::revoke(&mut conn, "s2").unwrap();
    add_server(&mut conn, "s3", "off", &[tool("y", "y", json!({}))]);
    store::set_enabled(&conn, "s3", false, 2).unwrap();
    // 新增工具默认不可用。
    snapshot::sync(
        &mut conn,
        "s1",
        &[
            tool("read", "Read a file", json!({"readOnlyHint": true})),
            tool("write", "w", json!({})),
        ],
        false,
        2,
    )
    .unwrap();

    let catalog = load(&conn, &McpPolicy::default(), None).unwrap();
    let names: Vec<&str> = catalog.tools.iter().map(|t| t.canonical.as_str()).collect();
    assert_eq!(names, vec!["mcp__files__read"]);
    let index = catalog.index();
    assert_eq!(index.servers.len(), 1);
    assert_eq!(index.servers[0].description, "files title");
    let facts = catalog.tool("mcp__files__read").unwrap().facts();
    assert_eq!(facts.read_only_hint, Some(true));
    assert!(!facts.destructive());
}

#[test]
fn policy_and_config_filters_apply() {
    let mut conn = conn();
    add_server(
        &mut conn,
        "s1",
        "files",
        &[tool("read", "r", json!({})), tool("del", "d", json!({}))],
    );
    let mut record = store::require(&conn, "s1").unwrap();
    record.draft.disabled_tools = vec!["del".into()];
    store::update_config(&conn, "s1", &record.draft, Some("fp-s1"), 2).unwrap();
    assert_eq!(
        load(&conn, &McpPolicy::default(), None)
            .unwrap()
            .tools
            .len(),
        1
    );

    let mut policy = McpPolicy::default();
    policy
        .tool_rules
        .insert("mcp__files__*".into(), RuleKind::Deny);
    assert!(load(&conn, &policy, None).unwrap().tools.is_empty());
    assert!(load(&conn, &McpPolicy::locked(), None)
        .unwrap()
        .tools
        .is_empty());
}

/// 设置页显示 ConfigInvalid 的服务器（例如 stdio 没有命令）不进目录。
#[test]
fn config_invalid_servers_are_excluded() {
    let mut conn = conn();
    add_server(&mut conn, "s1", "files", &[tool("read", "r", json!({}))]);
    add_server(&mut conn, "s2", "broken", &[tool("x", "x", json!({}))]);
    let mut record = store::require(&conn, "s2").unwrap();
    record.draft.command = Some(String::new());
    assert!(validate_draft(&record.draft).is_err());
    store::update_config(&conn, "s2", &record.draft, Some("fp-s2"), 2).unwrap();

    let catalog = load(&conn, &McpPolicy::default(), None).unwrap();
    let names: Vec<&str> = catalog.servers.iter().map(CatalogServer::name).collect();
    assert_eq!(names, vec!["files"]);
    let tools: Vec<&str> = catalog.tools.iter().map(|t| t.canonical.as_str()).collect();
    assert_eq!(tools, vec!["mcp__files__read"]);
}

/// 在目录里却没有可用工具的服务器带上运行态进 `unavailable`；已列出的、不在目录里的都不带。
#[test]
fn unlisted_catalog_servers_carry_their_runtime_state() {
    let mut conn = conn();
    add_server(&mut conn, "s1", "files", &[tool("read", "r", json!({}))]);
    add_server(&mut conn, "s2", "broken", &[]);
    add_server(&mut conn, "s3", "fresh", &[]);
    add_server(&mut conn, "s4", "off", &[]);
    store::set_enabled(&conn, "s4", false, 2).unwrap();
    let catalog = load(&conn, &McpPolicy::default(), None).unwrap();
    let index = catalog.index();
    let unavailable = catalog.unavailable(&index.servers, |id| {
        (id == "s2").then(|| {
            let error = McpErrorView {
                code: crate::mcp::codes::LOCAL_MCP_START_FAILED.into(),
                message: "exited".into(),
            };
            (McpServerStatus::Faulted, Some(error))
        })
    });
    let encoded = serde_json::to_value(&unavailable).unwrap();
    assert_eq!(
        encoded,
        json!([
            {"name": "broken", "state": "faulted", "error_code": "LOCAL_MCP_START_FAILED", "message": "exited"},
            {"name": "fresh", "state": "idle"},
        ])
    );
}

#[test]
fn changed_tools_stay_available_with_previous_definition() {
    let mut conn = conn();
    add_server(&mut conn, "s1", "files", &[tool("read", "old", json!({}))]);
    snapshot::sync(&mut conn, "s1", &[tool("read", "new", json!({}))], false, 2).unwrap();
    let catalog = load(&conn, &McpPolicy::default(), None).unwrap();
    let read = catalog.tool("mcp__files__read").unwrap();
    assert!(read.changed && read.facts().changed);
    assert_eq!(
        read.previous.as_ref().unwrap().description.as_deref(),
        Some("old")
    );
}

#[test]
fn requires_interaction_meta_is_detected() {
    let mut t = tool("pay", "p", json!({}));
    t.meta = Some(json!({"anthropic/requiresUserInteraction": true}));
    let tool = CatalogTool {
        canonical: "mcp__bank__pay".into(),
        server_id: "s".into(),
        server_name: "bank".into(),
        scope: "account".into(),
        tool: t,
        previous: None,
        changed: false,
    };
    assert!(tool.facts().requires_interaction);
}
