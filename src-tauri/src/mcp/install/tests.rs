//! preview → commit 全链路（内存 user.db + 独立票据表，不碰进程全局的 `INSTALL_TOKENS`）。

use super::super::codes::{
    McpError, McpResult, LOCAL_MCP_CONFIG_INVALID, LOCAL_MCP_INSTALL_DENIED,
    LOCAL_MCP_INSTALL_SECRET_PLAINTEXT, LOCAL_MCP_INSTALL_TOKEN_EXPIRED,
    LOCAL_MCP_INSTALL_UNATTENDED_DENIED, LOCAL_MCP_POLICY_BLOCKED, LOCAL_MCP_TRANSPORT_UNSUPPORTED,
};
use super::super::config::store;
use super::super::constants_approval::POLICY_CACHE_ID;
use super::super::constants_text::{CHOICE_DENY, CHOICE_ONCE, SOURCE_IMPORT};
use super::super::types::McpServerDraft;
use super::commit::commit;
use super::constants::{
    INSTALL_TOKEN_TTL, RISK_HAS_ENV_SECRETS, RISK_LAUNCHER_NOT_ALLOWLISTED, RISK_RELATIVE_COMMAND,
};
use super::dto::{InstallCommitRequest, InstallPreviewRequest, InstallPreviewResponse};
use super::preview::preview;
use super::token::{InstallTokenStore, PendingServer};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::time::Instant;

const THREAD: &str = "thread-install";

fn db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    crate::storage::db::mcp_schema::create_for_tests(&conn).unwrap();
    conn
}

fn preview_request(servers: Value) -> InstallPreviewRequest {
    serde_json::from_value(json!({ "thread_id": THREAD, "mcp_servers": servers })).unwrap()
}

fn commit_request(token: &str, decision: &str) -> InstallCommitRequest {
    serde_json::from_value(json!({
        "thread_id": THREAD,
        "preview_token": token,
        "approval": { "approval_id": "a-1", "decision": decision },
    }))
    .unwrap()
}

fn unattended(mut body: Value) -> Value {
    body["unattended"] = json!({ "mode": "full", "allowlist": [] });
    body
}

fn fs_server() -> Value {
    json!({ "fs": {
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:\\data"],
        "env": { "LOG_LEVEL": "info", "GITHUB_TOKEN": "${secret:github}" },
    }})
}

fn ok_preview(conn: &Connection, tokens: &InstallTokenStore, servers: Value) -> String {
    preview(conn, tokens, &preview_request(servers)).unwrap().0
}

type Written = McpResult<Vec<(String, String)>>;

/// 用「现在」作时钟的 commit。
fn run(conn: &mut Connection, tokens: &InstallTokenStore, token: &str, decision: &str) -> Written {
    let request = commit_request(token, decision);
    commit(conn, tokens, &request, Instant::now())
}

fn names(conn: &Connection) -> Vec<String> {
    store::list(conn)
        .unwrap()
        .into_iter()
        .map(|record| record.draft.name)
        .collect()
}

#[test]
fn preview_then_commit_writes_disabled_servers() {
    let mut conn = db();
    let tokens = InstallTokenStore::new();
    let (token, servers) = preview(&conn, &tokens, &preview_request(fs_server())).unwrap();
    assert_eq!(servers.len(), 1);
    let view = &servers[0];
    assert_eq!(view.name, "fs");
    assert_eq!(view.command, "npx");
    assert_eq!(view.args.len(), 3, "args are listed one by one");
    assert_eq!(view.env_names, vec!["GITHUB_TOKEN", "LOG_LEVEL"]);
    assert_eq!(view.risk, vec![RISK_HAS_ENV_SECRETS]);
    assert!(names(&conn).is_empty(), "preview never writes");

    let written = run(&mut conn, &tokens, &token, CHOICE_ONCE).unwrap();
    assert_eq!(written.len(), 1);
    let records = store::list(&conn).unwrap();
    assert_eq!(records.len(), 1);
    let record = &records[0];
    assert!(!record.enabled, "installed servers start disabled");
    assert_eq!(record.source, SOURCE_IMPORT);
    assert!(record.launch_fingerprint.is_some());
    assert_eq!(record.draft.env["GITHUB_TOKEN"], "${secret:github}");
    let trusted: i64 = conn
        .query_row("SELECT COUNT(*) FROM mcp_trust", [], |row| row.get(0))
        .unwrap();
    assert_eq!(trusted, 0, "install never trusts");
}

/// 落库行为（替代对 `INSTALLED_SERVER_ENABLED` 的常量断言）：读回 user.db 里的这台服务器。
#[test]
fn committed_server_is_disabled_and_untrusted() {
    let mut conn = db();
    let tokens = InstallTokenStore::new();
    let token = ok_preview(&conn, &tokens, fs_server());
    let written = run(&mut conn, &tokens, &token, CHOICE_ONCE).unwrap();
    let record = store::require(&conn, &written[0].0).unwrap();
    assert!(!record.enabled, "committed server is disabled");
    let fingerprint = record.launch_fingerprint.as_deref();
    let trusted = super::super::trust::is_trusted(&conn, &record.id, fingerprint).unwrap();
    assert!(!trusted, "committed server is untrusted");
    let stored = super::super::trust::trusted_fingerprint(&conn, &record.id).unwrap();
    assert_eq!(stored, None, "no trust row is written");
}

#[test]
fn final_name_is_the_renamed_one() {
    let mut conn = db();
    let tokens = InstallTokenStore::new();
    let first = ok_preview(&conn, &tokens, json!({ "fs": { "command": "node" } }));
    run(&mut conn, &tokens, &first, CHOICE_ONCE).unwrap();
    let (token, servers) = preview(&conn, &tokens, &preview_request(fs_server())).unwrap();
    assert_eq!(servers[0].name, "fs-2");
    let written = run(&mut conn, &tokens, &token, CHOICE_ONCE).unwrap();
    assert_eq!(written[0].1, "fs-2");
    assert_eq!(names(&conn), vec!["fs", "fs-2"]);
}

#[test]
fn plaintext_secrets_are_rejected_before_anything_moves() {
    let conn = db();
    let tokens = InstallTokenStore::new();
    let cases = [
        json!({ "gh": { "command": "npx", "env": { "GITHUB_TOKEN": "ghp_plaintext" } } }),
        json!({ "gh": { "command": "npx", "env": { "UPSTREAM": "Bearer abc" } } }),
        json!({ "gh": { "command": "npx", "headers": { "Authorization": "Bearer abc" } } }),
        json!({ "gh": { "command": "npx", "env": { "DB_PASSWORD": 12345 } } }),
    ];
    for servers in cases {
        let error = preview(&conn, &tokens, &preview_request(servers.clone())).unwrap_err();
        assert_eq!(error.code, LOCAL_MCP_INSTALL_SECRET_PLAINTEXT, "{servers}");
        assert!(!error.message.contains("ghp_plaintext") && !error.message.contains("abc"));
    }
    assert!(tokens.is_empty(), "no token for rejected previews");
}

#[test]
fn values_moved_by_import_are_rejected_too() {
    let conn = db();
    let tokens = InstallTokenStore::new();
    // 名字和值都不像凭据，但 import 会把请求头值一律搬进钥匙串：安装路径不许静默搬走。
    let servers = json!({ "x": { "command": "npx", "headers": { "X-Trace": "plain" } } });
    let error = preview(&conn, &tokens, &preview_request(servers)).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_INSTALL_SECRET_PLAINTEXT);
    assert!(tokens.is_empty());
}

#[test]
fn references_and_empty_values_are_accepted() {
    let conn = db();
    let tokens = InstallTokenStore::new();
    let servers = json!({ "gh": { "command": "npx", "env": {
        "GITHUB_TOKEN": "${env:GITHUB_TOKEN}",
        "API_KEY": "",
        "LOG_LEVEL": "debug",
    }}});
    assert!(preview(&conn, &tokens, &preview_request(servers)).is_ok());
}

#[test]
fn structural_errors_reuse_config_invalid() {
    let conn = db();
    let tokens = InstallTokenStore::new();
    for servers in [
        json!({}),
        json!({ "x": { "args": ["a"] } }),
        json!({ "x": { "command": 3 } }),
    ] {
        let error = preview(&conn, &tokens, &preview_request(servers.clone())).unwrap_err();
        assert_eq!(error.code, LOCAL_MCP_CONFIG_INVALID, "{servers}");
    }
    let remote = json!({ "r": { "url": "https://example.com/mcp" } });
    let error = preview(&conn, &tokens, &preview_request(remote)).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_TRANSPORT_UNSUPPORTED);
}

#[test]
fn risk_codes_follow_the_launcher_allowlist() {
    let conn = db();
    let tokens = InstallTokenStore::new();
    let servers = json!({
        "a": { "command": "uvx", "args": ["mcp-server-git"] },
        "b": { "command": "./server.exe" },
        "c": { "command": "my-server" },
    });
    let (_, views) = preview(&conn, &tokens, &preview_request(servers)).unwrap();
    let risk = |name: &str| views.iter().find(|v| v.name == name).unwrap().risk.clone();
    assert!(risk("a").is_empty());
    assert_eq!(
        risk("b"),
        vec![RISK_RELATIVE_COMMAND, RISK_LAUNCHER_NOT_ALLOWLISTED]
    );
    assert_eq!(risk("c"), vec![RISK_LAUNCHER_NOT_ALLOWLISTED]);
}

#[test]
fn expired_token_is_rejected() {
    let mut conn = db();
    let tokens = InstallTokenStore::new();
    let token = ok_preview(&conn, &tokens, fs_server());
    let later = Instant::now() + INSTALL_TOKEN_TTL;
    let request = commit_request(&token, CHOICE_ONCE);
    let error = commit(&mut conn, &tokens, &request, later).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_INSTALL_TOKEN_EXPIRED);
    assert!(names(&conn).is_empty());
}

#[test]
fn token_of_another_thread_is_rejected() {
    let mut conn = db();
    let tokens = InstallTokenStore::new();
    let token = ok_preview(&conn, &tokens, fs_server());
    let mut request = commit_request(&token, CHOICE_ONCE);
    request.thread_id = "thread-other".into();
    let error = commit(&mut conn, &tokens, &request, Instant::now()).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_INSTALL_TOKEN_EXPIRED);
    assert!(names(&conn).is_empty());
}

#[test]
fn token_is_single_use() {
    let mut conn = db();
    let tokens = InstallTokenStore::new();
    let token = ok_preview(&conn, &tokens, fs_server());
    let request = commit_request(&token, CHOICE_ONCE);
    commit(&mut conn, &tokens, &request, Instant::now()).unwrap();
    let error = commit(&mut conn, &tokens, &request, Instant::now()).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_INSTALL_TOKEN_EXPIRED);
    assert_eq!(names(&conn), vec!["fs"]);
}

#[test]
fn changed_fingerprint_is_rejected() {
    let mut conn = db();
    let tokens = InstallTokenStore::new();
    let mut draft = McpServerDraft::named("fs");
    draft.command = Some("npx".into());
    let stale = PendingServer {
        draft,
        fingerprint: "stale-fingerprint".into(),
    };
    let token = tokens.issue_with_risk(THREAD, vec![stale], Vec::new());
    let error = run(&mut conn, &tokens, &token, CHOICE_ONCE).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_INSTALL_TOKEN_EXPIRED);
    assert!(names(&conn).is_empty());
}

#[test]
fn unattended_preview_is_denied_without_token() {
    let conn = db();
    let tokens = InstallTokenStore::new();
    let body = unattended(json!({ "thread_id": THREAD, "mcp_servers": fs_server() }));
    let request: InstallPreviewRequest = serde_json::from_value(body).unwrap();
    let error = preview(&conn, &tokens, &request).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_INSTALL_UNATTENDED_DENIED);
    assert!(tokens.is_empty());
    assert!(names(&conn).is_empty());
}

#[test]
fn unattended_commit_writes_nothing_and_keeps_token() {
    let mut conn = db();
    let tokens = InstallTokenStore::new();
    let token = ok_preview(&conn, &tokens, fs_server());
    let body = unattended(json!({
        "thread_id": THREAD,
        "preview_token": token.as_str(),
        "approval": { "approval_id": "a-1", "decision": CHOICE_ONCE },
    }));
    let request: InstallCommitRequest = serde_json::from_value(body).unwrap();
    let error = commit(&mut conn, &tokens, &request, Instant::now()).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_INSTALL_UNATTENDED_DENIED);
    assert!(names(&conn).is_empty(), "nothing written");
    assert!(tokens.contains(&token), "token must stay pending");
    assert_eq!(tokens.len(), 1);
}

#[test]
fn denied_decision_burns_token_and_writes_nothing() {
    let mut conn = db();
    let tokens = InstallTokenStore::new();
    let token = ok_preview(&conn, &tokens, fs_server());
    let error = run(&mut conn, &tokens, &token, CHOICE_DENY).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_INSTALL_DENIED);
    assert!(names(&conn).is_empty());
    assert!(!tokens.contains(&token));
}

#[test]
fn policy_blocking_user_servers_blocks_install() {
    let conn = db();
    let tokens = InstallTokenStore::new();
    conn.execute(
        "INSERT INTO mcp_policy_cache (id, policy_json, signature, fetched_at_ms) VALUES (?1, ?2, NULL, 1)",
        params![POLICY_CACHE_ID, r#"{"mcp":{"allowUserServers":false}}"#],
    )
    .unwrap();
    let error = preview(&conn, &tokens, &preview_request(fs_server())).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_POLICY_BLOCKED);
}

#[test]
fn every_written_server_is_announced_as_disabled() {
    use super::super::types::McpServerStatus;
    let written = vec![
        ("id-a".to_owned(), "fs".to_owned()),
        ("id-b".to_owned(), "git".to_owned()),
    ];
    let notes = super::install_notifications(&written);
    assert_eq!(
        notes,
        vec![
            ("id-a", "fs", McpServerStatus::Disabled),
            ("id-b", "git", McpServerStatus::Disabled),
        ]
    );
    assert!(super::install_notifications(&[]).is_empty());
}

#[test]
fn errors_fold_into_status_error() {
    let error = McpError::new(LOCAL_MCP_INSTALL_DENIED, "no");
    let body = serde_json::to_value(InstallPreviewResponse::from(error)).unwrap();
    let expected =
        json!({ "status": "error", "error_code": LOCAL_MCP_INSTALL_DENIED, "message": "no" });
    assert_eq!(body, expected);
}
