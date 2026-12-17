//! 本地 MCP 设置页命令（服务器、导入、信任、运行控制）。薄入口：鉴权 / 作用域守卫后转给
//! [`crate::mcp::McpService`]。工具、规则、密钥、日志命令在 [`super::mcp_tools`]。
//!
//! 写命令都带 `scope_token`：账号切换期间拒绝写入，防止把 A 账号的配置写进 B 账号的库。

use crate::commands::error::CommandResult;
#[cfg(feature = "gui")]
use crate::commands::scope_guard::account_write_guard;
use crate::mcp::types::McpServerSummary;
#[cfg(feature = "gui")]
use crate::mcp::types::{McpImportPreview, McpServerDetail, McpServerDraft, McpTestResult};
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

/// 全部服务器的摘要（含汇总状态、工具计数、最近错误）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_list_servers(state: State<'_, AppState>) -> CommandResult<Vec<McpServerSummary>> {
    mcp_list_servers_inner(&state).await
}

/// [`mcp_list_servers`] 的主体（不带 tauri 类型，终端桥直接调）。
pub async fn mcp_list_servers_inner(state: &AppState) -> CommandResult<Vec<McpServerSummary>> {
    Ok(state.mcp.list_servers().await?)
}

/// 单个服务器详情：配置、确认卡、信任指纹、密钥状态。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_get_server(
    state: State<'_, AppState>,
    server_id: String,
) -> CommandResult<McpServerDetail> {
    Ok(state.mcp.get_server(server_id).await?)
}

/// 新建（`server_id` 为空）或更新；启动指纹变化时停进程并回到「待信任」。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_upsert_server(
    state: State<'_, AppState>,
    server_id: Option<String>,
    draft: McpServerDraft,
    scope_token: AccountScopeToken,
) -> CommandResult<McpServerDetail> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_upsert_server").await?;
    Ok(state.mcp.upsert_server(server_id, draft).await?)
}

/// 删除服务器及其专用密钥、信任、快照、规则。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_delete_server(
    state: State<'_, AppState>,
    server_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_delete_server").await?;
    Ok(state.mcp.delete_server(server_id).await?)
}

/// 启用 / 停用；停用立即关闭进程。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_set_enabled(
    state: State<'_, AppState>,
    server_id: String,
    enabled: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<McpServerSummary> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_set_enabled").await?;
    Ok(state.mcp.set_enabled(server_id, enabled).await?)
}

/// 解析粘贴的配置 / 安装链接，只预览不写入；密钥值不回前端。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_preview_import(
    state: State<'_, AppState>,
    text: String,
    scope_token: AccountScopeToken,
) -> CommandResult<McpImportPreview> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_preview_import").await?;
    Ok(state.mcp.preview_import(text).await?)
}

/// 写入选中的导入项（`names` 为空 = 全部）；明文密钥移入钥匙串，服务器进入「待信任」。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_commit_import(
    state: State<'_, AppState>,
    text: String,
    names: Option<Vec<String>>,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<McpServerSummary>> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_commit_import").await?;
    Ok(state.mcp.commit_import(text, names).await?)
}

/// 确认卡点「启用」：记录当前启动指纹。`expected_fingerprint` 与当前不符时拒绝（配置刚被改过）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_trust_server(
    state: State<'_, AppState>,
    server_id: String,
    expected_fingerprint: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<McpServerDetail> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_trust_server").await?;
    Ok(state
        .mcp
        .trust_server(server_id, expected_fingerprint)
        .await?)
}

/// 撤销信任：停进程、规则暂停，服务器回到「待信任」。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_revoke_trust(
    state: State<'_, AppState>,
    server_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_revoke_trust").await?;
    Ok(state.mcp.revoke_trust(server_id).await?)
}

/// 测试连接：重新启动并拉一次目录，返回耗时、协议版本、工具数或错误。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_test_connection(
    state: State<'_, AppState>,
    server_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<McpTestResult> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_test_connection").await?;
    Ok(state.mcp.test_connection(server_id).await)
}

/// 「重新连接」：清掉故障 / 退避后立即启动。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_restart(
    state: State<'_, AppState>,
    server_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<McpServerSummary> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_restart").await?;
    Ok(state.mcp.restart(server_id).await?)
}

/// 停止进程（下次调用按需重启）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_stop(
    state: State<'_, AppState>,
    server_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_stop").await?;
    state.mcp.stop(&server_id, true).await;
    Ok(())
}
