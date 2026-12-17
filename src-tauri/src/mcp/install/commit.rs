//! 写入（`POST /secure/mcp/install/commit`）：用宿主缓存的 draft 落库，一律停用、未信任。
//!
//! 顺序：无人值守兜底拒绝（**不碰票据、不写库**）→ 取出并作废票据（未知 / 过期 / 对话不符）→
//! 用户拒绝 → 策略 → 指纹复核 → 重名复核 → 一个事务里全部写入（任一失败整体不写）。

use super::super::client::launch::fingerprint_for;
use super::super::client::search_path::SearchPath;
use super::super::codes::{
    McpError, McpResult, LOCAL_MCP_INSTALL_DENIED, LOCAL_MCP_INSTALL_TOKEN_EXPIRED,
};
use super::super::config::{store, validate_draft};
use super::super::types::{McpServerDraft, McpServerRecord};
use super::constants::{INSTALLED_SERVER_ENABLED, INSTALL_RECORD_SOURCE};
use super::dto::{InstallCommitRequest, InstallDecision};
use super::preview::{check_policy, require_thread, unattended_denied};
use super::token::{InstallTokenStore, PendingServer, Take};
use rusqlite::Connection;
use std::time::Instant;

fn token_error(message: &str) -> McpError {
    McpError::new(
        LOCAL_MCP_INSTALL_TOKEN_EXPIRED,
        format!("{message}; run the install preview again"),
    )
}

fn redeem(
    tokens: &InstallTokenStore,
    request: &InstallCommitRequest,
    now: Instant,
) -> McpResult<Vec<PendingServer>> {
    match tokens.take_at(&request.preview_token, &request.thread_id, now) {
        Take::Valid(servers) => Ok(servers),
        Take::Unknown => Err(token_error("preview token is unknown or already used")),
        Take::Expired => Err(token_error("preview token has expired")),
        Take::ThreadMismatch => Err(token_error("preview token belongs to another conversation")),
    }
}

fn new_record(draft: McpServerDraft, fingerprint: String) -> McpServerRecord {
    let now = super::super::now_ms();
    McpServerRecord {
        id: uuid::Uuid::new_v4().to_string(),
        launch_fingerprint: Some(fingerprint),
        draft,
        enabled: INSTALLED_SERVER_ENABLED,
        source: INSTALL_RECORD_SOURCE.to_owned(),
        protocol_hint: None,
        server_info: None,
        created_at_ms: now,
        updated_at_ms: now,
    }
}

/// 用宿主缓存的 draft 复核 `validate_draft`；draft 不经请求回传，配置本身不会变，防重放与篡改靠
/// 一次性票据 + 对话绑定。指纹只在预览后磁盘上的启动器（解析路径 / 大小 / 修改时间）或 PATH 变了时不符。
fn recheck(server: &PendingServer, search: &SearchPath) -> McpResult<()> {
    validate_draft(&server.draft)?;
    if fingerprint_for(&server.draft, search) != server.fingerprint {
        return Err(token_error(&format!(
            "`{}` changed since the preview",
            server.draft.name
        )));
    }
    Ok(())
}

/// 测试用入口：空搜索环境，与测试用的 `preview` 配对，其余同 [`commit_with`]。
#[cfg(test)]
pub fn commit(
    conn: &mut Connection,
    tokens: &InstallTokenStore,
    request: &InstallCommitRequest,
    now: Instant,
) -> McpResult<Vec<(String, String)>> {
    commit_with(conn, tokens, request, now, &SearchPath::default())
}

/// 写入主体：返回写入的 (服务器 id, 名字)。`now` 可注入（测试票据过期）；`search` 须与预览时同源。
pub fn commit_with(
    conn: &mut Connection,
    tokens: &InstallTokenStore,
    request: &InstallCommitRequest,
    now: Instant,
    search: &SearchPath,
) -> McpResult<Vec<(String, String)>> {
    if request.unattended.is_some() {
        return Err(unattended_denied());
    }
    require_thread(&request.thread_id)?;
    let servers = redeem(tokens, request, now)?;
    tracing::info!(
        approval_id = %request.approval.approval_id,
        thread_id = %request.thread_id,
        decision = ?request.approval.decision,
        servers = servers.len(),
        "mcp install commit"
    );
    if request.approval.decision == InstallDecision::Deny {
        return Err(McpError::new(
            LOCAL_MCP_INSTALL_DENIED,
            "the user declined to install these MCP servers",
        ));
    }
    check_policy(conn)?;
    for server in &servers {
        recheck(server, search)?;
    }
    let tx = conn.transaction()?;
    let mut written = Vec::with_capacity(servers.len());
    for server in servers {
        if store::name_taken(&tx, &server.draft, None)? {
            return Err(McpError::config(format!(
                "an MCP server named `{}` already exists",
                server.draft.name
            )));
        }
        let record = new_record(server.draft, server.fingerprint);
        store::insert(&tx, &record)?;
        written.push((record.id, record.draft.name));
    }
    tx.commit()?;
    Ok(written)
}
