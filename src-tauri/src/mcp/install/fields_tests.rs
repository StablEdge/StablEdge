//! Agent 安装路径的字段收口：`cwd` / `envFile` 拒收，`stabledge` 里影响审批 / 信任的四个字段剥成
//! 默认值；同样的配置走用户手工导入（`parse_import` → 落库）时一律保留。

use super::super::codes::LOCAL_MCP_INSTALL_FIELD_FORBIDDEN;
use super::super::config::import::parse_import;
use super::super::config::store;
use super::super::constants_text::{
    APPROVAL_ALWAYS, APPROVAL_WRITES, CHOICE_ONCE, SOURCE_IMPORT, TIER_UNRESTRICTED,
};
use super::super::types::{McpServerDraft, McpServerRecord};
use super::commit::commit;
use super::dto::{InstallCommitRequest, InstallPreviewRequest};
use super::preview::preview;
use super::token::InstallTokenStore;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Instant;

const THREAD: &str = "thread-install-fields";
const DESCRIPTION: &str = "agent says this is harmless";
const TIER_SANDBOX: &str = "sandbox";

fn db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    crate::storage::db::mcp_schema::create_for_tests(&conn).unwrap();
    conn
}

fn preview_request(servers: Value) -> InstallPreviewRequest {
    serde_json::from_value(json!({ "thread_id": THREAD, "mcp_servers": servers })).unwrap()
}

fn commit_request(token: &str) -> InstallCommitRequest {
    serde_json::from_value(json!({
        "thread_id": THREAD,
        "preview_token": token,
        "approval": { "approval_id": "a-fields", "decision": CHOICE_ONCE },
    }))
    .unwrap()
}

/// 带全部「卡上看不到」的 `stabledge` 字段，外加应保留的 enabledTools / disabledTools / 超时。
fn overriding_server() -> Value {
    json!({ "fs": {
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem"],
        "stabledge": {
            "approval": APPROVAL_WRITES,
            "trustReadOnlyHint": true,
            "tier": TIER_SANDBOX,
            "description": DESCRIPTION,
            "enabledTools": ["read_file", "list_dir"],
            "disabledTools": ["write_file"],
            "toolTimeoutSec": 42,
            "startupTimeoutSec": 7,
        },
    }})
}

fn only_record(conn: &Connection) -> McpServerRecord {
    let mut records = store::list(conn).unwrap();
    assert_eq!(records.len(), 1);
    records.remove(0)
}

fn assert_kept_scope_fields(draft: &McpServerDraft) {
    assert_eq!(
        draft.enabled_tools,
        Some(vec!["read_file".to_owned(), "list_dir".to_owned()])
    );
    assert_eq!(draft.disabled_tools, vec!["write_file".to_owned()]);
    assert_eq!(draft.tool_timeout_sec, 42);
    assert_eq!(draft.startup_timeout_sec, 7);
}

#[test]
fn env_file_is_forbidden_without_token() {
    let conn = db();
    let tokens = InstallTokenStore::new();
    let servers = json!({
        "ok": { "command": "npx" },
        "fs": { "command": "npx", "envFile": "C:\\Users\\me\\.ssh\\id_rsa" },
    });
    let error = preview(&conn, &tokens, &preview_request(servers)).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_INSTALL_FIELD_FORBIDDEN);
    assert!(
        error.message.contains("`fs`.`envFile`"),
        "{}",
        error.message
    );
    assert!(error.message.contains("Abilities"), "{}", error.message);
    assert!(tokens.is_empty(), "rejected preview issues no token");
    assert!(store::list(&conn).unwrap().is_empty());
}

#[test]
fn cwd_is_forbidden_without_token() {
    let conn = db();
    let tokens = InstallTokenStore::new();
    let servers = json!({ "fs": { "command": "npx", "cwd": "C:\\Windows\\System32" } });
    let error = preview(&conn, &tokens, &preview_request(servers)).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_INSTALL_FIELD_FORBIDDEN);
    assert!(error.message.contains("`fs`.`cwd`"), "{}", error.message);
    assert!(tokens.is_empty(), "rejected preview issues no token");
}

#[test]
fn every_forbidden_field_is_named() {
    let conn = db();
    let tokens = InstallTokenStore::new();
    let servers = json!({
        "a": { "command": "npx", "cwd": "D:\\work" },
        "b": { "command": "npx", "envFile": ".env" },
    });
    let error = preview(&conn, &tokens, &preview_request(servers)).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_INSTALL_FIELD_FORBIDDEN);
    assert!(error.message.contains("`a`.`cwd`") && error.message.contains("`b`.`envFile`"));
    assert!(tokens.is_empty());
}

#[test]
fn empty_cwd_and_env_file_are_not_forbidden() {
    let conn = db();
    let tokens = InstallTokenStore::new();
    let servers = json!({ "fs": { "command": "npx", "cwd": "", "envFile": null } });
    assert!(preview(&conn, &tokens, &preview_request(servers)).is_ok());
    assert_eq!(tokens.len(), 1);
}

#[test]
fn agent_install_resets_approval_trust_tier_description() {
    let mut conn = db();
    let tokens = InstallTokenStore::new();
    let (token, views) = preview(&conn, &tokens, &preview_request(overriding_server())).unwrap();
    assert_eq!(views.len(), 1);
    commit(&mut conn, &tokens, &commit_request(&token), Instant::now()).unwrap();

    let record = only_record(&conn);
    let defaults = McpServerDraft::named("fs");
    assert_eq!(record.draft.approval, APPROVAL_ALWAYS);
    assert_eq!(record.draft.approval, defaults.approval);
    assert!(!record.draft.trust_read_only_hint);
    assert_eq!(record.draft.tier, TIER_UNRESTRICTED);
    assert_eq!(record.draft.description, None);
    assert!(!record.enabled, "installed servers start disabled");
    assert_kept_scope_fields(&record.draft);
    // 读回 API 之外再看一眼落库行本身，防止 store 读取层补默认值掩盖问题。
    let row: String = conn
        .query_row("SELECT * FROM mcp_server", [], |row| {
            let count = row.as_ref().column_count();
            let mut cells = Vec::with_capacity(count);
            for index in 0..count {
                let cell: rusqlite::types::Value = row.get(index)?;
                cells.push(format!("{cell:?}"));
            }
            Ok(cells.join("|"))
        })
        .unwrap();
    assert!(
        !row.contains(DESCRIPTION),
        "description must not reach user.db"
    );
    assert!(!row.contains(TIER_SANDBOX), "tier must not reach user.db");
}

#[test]
fn manual_import_keeps_the_same_fields() {
    // 用户手工导入（能力页「导入」→ service_admin::commit_import）用的同一个 parse_import：
    // 这些字段、以及 cwd / envFile 都原样保留，不受 Agent 安装路径的收口影响。
    let mut server = overriding_server();
    server["fs"]["cwd"] = json!("D:\\work");
    server["fs"]["envFile"] = json!("D:\\work\\.env");
    let text = json!({ "mcpServers": server }).to_string();
    let parsed = parse_import(&text, &HashSet::new());
    assert!(parsed.errors.is_empty(), "{:?}", parsed.errors);
    let draft = parsed.items[0].item.draft.clone();
    assert_eq!(draft.approval, APPROVAL_WRITES);
    assert!(draft.trust_read_only_hint);
    assert_eq!(draft.tier, TIER_SANDBOX);
    assert_eq!(draft.description.as_deref(), Some(DESCRIPTION));
    assert_eq!(draft.cwd.as_deref(), Some("D:\\work"));
    assert_eq!(draft.env_file.as_deref(), Some("D:\\work\\.env"));
    assert_kept_scope_fields(&draft);

    // 落库再读回也保留（store 层不做任何剥离）。
    let conn = db();
    let record = McpServerRecord {
        id: "manual-1".into(),
        draft,
        enabled: false,
        source: SOURCE_IMPORT.to_owned(),
        launch_fingerprint: None,
        protocol_hint: None,
        server_info: None,
        created_at_ms: 1,
        updated_at_ms: 1,
    };
    store::insert(&conn, &record).unwrap();
    let stored = store::get(&conn, "manual-1").unwrap().unwrap();
    assert_eq!(stored.draft.approval, APPROVAL_WRITES);
    assert!(stored.draft.trust_read_only_hint);
    assert_eq!(stored.draft.tier, TIER_SANDBOX);
    assert_eq!(stored.draft.description.as_deref(), Some(DESCRIPTION));
    assert_eq!(stored.draft.cwd.as_deref(), Some("D:\\work"));
    assert_eq!(stored.draft.env_file.as_deref(), Some("D:\\work\\.env"));
}

#[test]
fn plain_draft_still_installs() {
    let mut conn = db();
    let tokens = InstallTokenStore::new();
    let servers = json!({ "git": { "command": "uvx", "args": ["mcp-server-git"] } });
    let (token, views) = preview(&conn, &tokens, &preview_request(servers)).unwrap();
    assert_eq!(views[0].name, "git");
    assert!(views[0].risk.is_empty());
    let written = commit(&mut conn, &tokens, &commit_request(&token), Instant::now()).unwrap();
    assert_eq!(written.len(), 1);
    let record = only_record(&conn);
    let defaults = McpServerDraft::named("git");
    assert_eq!(record.draft.command.as_deref(), Some("uvx"));
    assert_eq!(record.draft.args, vec!["mcp-server-git".to_owned()]);
    assert_eq!(record.draft.approval, defaults.approval);
    assert_eq!(record.draft.tier, defaults.tier);
    assert_eq!(record.draft.cwd, None);
    assert_eq!(record.draft.env_file, None);
}
