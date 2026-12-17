//! Q398（永久规则）：外部任务会话不能安装 MCP。两道拒绝：审批登记（弹卡前，不登记票据）与 commit
//! （审批核验之前，不消费票据）。
//!
//! 登记走 `routes::install_approval_gate::register_mcp_with`，commit 走 `mcp_origin_denied`；被拒时断言
//! 预览票据还在、审批票据没登记 / 没被消费、user.db 没写入。依赖 6a3719b38（gate2-external）的 `gate::external_session_of`。

use super::exec_cap_tests::{assert_derived_cap, constrained_users, external_issue, release};
use super::fixtures::{db, AGENT};
use crate::issues::constants::ISSUES_DB_FILE;
use crate::issues::exec_cap::ExecCap;
use crate::mcp::codes::LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED;
use crate::mcp::install::commit::commit;
use crate::mcp::install::dto::{InstallCommitRequest, InstallCommitResponse};
use crate::mcp::install::preview::preview;
use crate::mcp::install::token::InstallTokenStore;
use crate::security::approval_ticket::codes::SKILL_INSTALL_APPROVAL_MISSING;
use crate::security::approval_ticket::decide::InstallKind;
use crate::security::approval_ticket::{now_secs, TicketBinding, TicketRequest, TicketStore};
use crate::security::server::routes::install_approval_gate::{
    external_session, mcp_origin_denied, register_mcp_with,
};
use crate::security::server::routes::install_approval_ticket::ApprovalRegisterRequest;
use axum::http::StatusCode;
use rusqlite::Connection;
use serde_json::json;
use std::path::Path;
use std::time::Instant;

const SERVER: &str = "fs";

fn user_db(root: &Path) -> Connection {
    let users = crate::storage::db::open_user_db(root).unwrap();
    users
        .execute(
            "INSERT OR IGNORE INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', '1')",
            [AGENT],
        )
        .unwrap();
    users
}

fn rows(users: &Connection) -> i64 {
    users
        .query_row("SELECT COUNT(*) FROM mcp_server", [], |row| row.get(0))
        .unwrap()
}

fn issue_preview(users: &Connection, tokens: &InstallTokenStore) -> String {
    let request = serde_json::from_value(json!({
        "thread_id": AGENT,
        "mcp_servers": { SERVER: { "command": "npx", "args": ["-y", "server-filesystem"] } },
    }))
    .unwrap();
    preview(users, tokens, &request).unwrap().0
}

fn commit_request(token: &str, approval_id: &str) -> InstallCommitRequest {
    serde_json::from_value(json!({
        "thread_id": AGENT,
        "preview_token": token,
        "approval": { "approval_id": approval_id, "decision": "once" },
    }))
    .unwrap()
}

fn ticket<'a>(approval_id: &'a str, token: &'a str) -> TicketRequest<'a> {
    TicketRequest {
        kind: InstallKind::Mcp,
        approval_id,
        thread_id: AGENT,
        preview_token: token,
        binding: TicketBinding::batch(&[SERVER.to_owned()]),
    }
}

/// 外部会话带着用户已批准的有效票据仍被拒：两张票据都还在，user.db 没写。
async fn assert_denied_with_valid_ticket(root: &Path, call: &str) {
    let users = user_db(root);
    let tokens = InstallTokenStore::new();
    let token = issue_preview(&users, &tokens);
    let approval_id = format!("{AGENT}:mcp_install:{call}");
    let store = TicketStore::default();
    store
        .register(ticket(&approval_id, &token), now_secs())
        .unwrap();
    store.resolve(&approval_id, true, now_secs()).unwrap();

    let denied = mcp_origin_denied(root.to_path_buf(), Some(AGENT.to_owned())).await;
    match denied {
        Some(InstallCommitResponse::Error { error_code, .. }) => {
            assert_eq!(error_code, LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED)
        }
        other => panic!("external session must be denied, got {other:?}"),
    }
    assert_eq!(rows(&users), 0, "user.db must stay untouched");
    assert!(tokens.contains(&token), "preview token is not redeemed");
    assert_eq!(
        store.consume(&ticket(&approval_id, &token), now_secs()),
        Ok(()),
        "approval ticket is not consumed by the origin denial"
    );
}

fn registration(approval_id: &str, token: &str) -> ApprovalRegisterRequest {
    ApprovalRegisterRequest {
        approval_id: approval_id.to_owned(),
        thread_id: AGENT.to_owned(),
        preview_token: token.to_owned(),
        gate_thread_id: Some(AGENT.to_owned()),
    }
}

/// 登记一次的结果与现场：拒绝时是 `(status, code, retryable)`。
struct Registration {
    result: Result<(), (StatusCode, String, bool)>,
    tokens: InstallTokenStore,
    token: String,
    approval_id: String,
    store: TicketStore,
}

/// 按来源推导后登记（与路由同序：先推导来源，再登记）。
async fn register_from(root: &Path, call: &str) -> Registration {
    let users = user_db(root);
    let tokens = InstallTokenStore::new();
    let token = issue_preview(&users, &tokens);
    let approval_id = format!("{AGENT}:mcp_install:{call}");
    let store = TicketStore::default();
    let request = registration(&approval_id, &token);
    let external = external_session(root.to_path_buf(), Some(AGENT.to_owned())).await;
    let binding = Some(TicketBinding::batch(&[SERVER.to_owned()]));
    let result = register_mcp_with(&request, binding, external, &store, now_secs())
        .map(|done| assert!(done.registered))
        .map_err(|(status, body)| (status, body.0.code.clone(), body.0.retryable));
    Registration {
        result,
        tokens,
        token,
        approval_id,
        store,
    }
}

/// 外部会话登记被拒：403 + 专用码、不可重试，票据表里没有这张票，预览票据还在。
async fn assert_registration_denied(root: &Path, call: &str) {
    let Registration {
        result,
        tokens,
        token,
        approval_id,
        store,
    } = register_from(root, call).await;
    let (status, code, retryable) = result.expect_err("external session must not register");
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(code, LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED);
    assert!(!retryable);
    assert_eq!(
        store.resolve(&approval_id, true, now_secs()).err(),
        Some(SKILL_INSTALL_APPROVAL_MISSING),
        "no approval ticket is registered"
    );
    assert!(tokens.contains(&token), "preview token is kept");
}

#[tokio::test]
async fn free_session_registers_approval() {
    let (dir, _issues) = db();
    let done = register_from(dir.path(), "free-reg").await;
    assert_eq!(done.result, Ok(()));
    let resolved = done.store.resolve(&done.approval_id, true, now_secs());
    assert!(resolved.is_ok(), "free session ticket is registered");
    assert!(done.tokens.contains(&done.token));
}

#[tokio::test]
async fn capped_external_session_registration_is_denied() {
    let (dir, mut issues) = db();
    external_issue(&mut issues);
    constrained_users(dir.path());
    assert_registration_denied(dir.path(), "capped-reg").await;
}

#[tokio::test]
async fn released_external_session_registration_is_still_denied() {
    let (dir, mut issues) = db();
    let (intake_id, issue_id) = external_issue(&mut issues);
    release(&issues, &intake_id, &issue_id);
    constrained_users(dir.path());
    assert_derived_cap(dir.path(), AGENT, ExecCap::LocalEdit);
    assert_registration_denied(dir.path(), "released-reg").await;
}

#[tokio::test]
async fn registration_derivation_failure_is_denied() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(ISSUES_DB_FILE), b"not a sqlite database").unwrap();
    assert_registration_denied(dir.path(), "corrupt-reg").await;
}

#[tokio::test]
async fn free_session_passes_origin_check_and_writes() {
    let (dir, _issues) = db();
    let mut users = user_db(dir.path());
    let tokens = InstallTokenStore::new();
    let token = issue_preview(&users, &tokens);
    let denied = mcp_origin_denied(dir.path().to_path_buf(), Some(AGENT.to_owned())).await;
    assert!(denied.is_none(), "{denied:?}");
    let request = commit_request(&token, &format!("{AGENT}:mcp_install:free"));
    let written = commit(&mut users, &tokens, &request, Instant::now()).unwrap();
    assert_eq!(written.len(), 1);
    assert_eq!(rows(&users), 1);
}

#[tokio::test]
async fn capped_external_session_is_denied_even_with_valid_ticket() {
    let (dir, mut issues) = db();
    external_issue(&mut issues);
    constrained_users(dir.path());
    assert_derived_cap(dir.path(), AGENT, ExecCap::NoExec);
    assert_denied_with_valid_ticket(dir.path(), "capped").await;
}

#[tokio::test]
async fn released_external_session_is_still_denied() {
    let (dir, mut issues) = db();
    let (intake_id, issue_id) = external_issue(&mut issues);
    release(&issues, &intake_id, &issue_id);
    constrained_users(dir.path());
    assert_derived_cap(dir.path(), AGENT, ExecCap::LocalEdit);
    assert_denied_with_valid_ticket(dir.path(), "released").await;
}

#[tokio::test]
async fn derivation_failure_is_denied() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(ISSUES_DB_FILE), b"not a sqlite database").unwrap();
    assert_denied_with_valid_ticket(dir.path(), "corrupt").await;
}
