//! 本地 MCP 设置页命令（工具、审批规则、专用密钥、日志与诊断）。薄入口，逻辑在
//! [`crate::mcp::McpService`]。密钥只写不读：没有任何命令返回密钥值。

use crate::commands::error::CommandResult;
#[cfg(feature = "gui")]
use crate::commands::scope_guard::{account_write_guard, require_current_scope};
use crate::mcp::types::McpToolView;
#[cfg(feature = "gui")]
use crate::mcp::types::{McpCredentialInput, McpLogs, McpRuleView, McpSecretStatus};
#[cfg(feature = "gui")]
use crate::mcp::types_oauth::McpOAuthStatus;
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

/// 工具列表（来自快照，不启动进程）；`refresh = true` 时启动进程重新拉目录。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_list_tools(
    state: State<'_, AppState>,
    server_id: String,
    refresh: bool,
) -> CommandResult<Vec<McpToolView>> {
    mcp_list_tools_inner(&state, server_id, refresh).await
}

/// [`mcp_list_tools`] 的主体（不带 tauri 类型，终端桥直接调）。
pub async fn mcp_list_tools_inner(
    state: &AppState,
    server_id: String,
    refresh: bool,
) -> CommandResult<Vec<McpToolView>> {
    Ok(state.mcp.list_tools(server_id, refresh).await?)
}

/// 单个工具的可用开关（不影响启动指纹，即时生效）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_set_tool_enabled(
    state: State<'_, AppState>,
    server_id: String,
    tool: String,
    enabled: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_set_tool_enabled").await?;
    Ok(state.mcp.set_tool_enabled(server_id, tool, enabled).await?)
}

/// 确认新增 / 已变更的工具（`tools` 为空 = 全部），返回确认条数。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_accept_tool_changes(
    state: State<'_, AppState>,
    server_id: String,
    tools: Option<Vec<String>>,
    scope_token: AccountScopeToken,
) -> CommandResult<u32> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_accept_tool_changes").await?;
    Ok(state.mcp.accept_tool_changes(server_id, tools).await?)
}

/// 批量「始终允许」：给选中的工具各写一条工具级规则，返回涉及的工具数。不写服务器级规则，
/// 以后新增的工具仍要问。名单里有不存在的工具时整批拒绝（`LOCAL_MCP_TOOL_NOT_FOUND`）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_allow_tools(
    state: State<'_, AppState>,
    server_id: String,
    tools: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<u32> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_allow_tools").await?;
    Ok(state.mcp.allow_tools(server_id, tools).await?)
}

/// 全部「始终允许 / 拒绝」规则。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_list_rules(state: State<'_, AppState>) -> CommandResult<Vec<McpRuleView>> {
    Ok(state.mcp.list_rules().await?)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_delete_rule(
    state: State<'_, AppState>,
    rule_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_delete_rule").await?;
    Ok(state.mcp.delete_rule(rule_id).await?)
}

/// 「重置全部 MCP 选择」：删除全部审批规则与本对话内允许，返回删除的规则数。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_reset_choices(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<u32> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_reset_choices").await?;
    Ok(state.mcp.reset_choices().await?)
}

/// 写入服务器专用密钥（钥匙串）；运行中的进程会停掉，下次用新值启动。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_set_secret(
    state: State<'_, AppState>,
    server_id: String,
    key: String,
    value: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_set_secret").await?;
    Ok(state.mcp.set_secret(server_id, key, value).await?)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_delete_secret(
    state: State<'_, AppState>,
    server_id: String,
    key: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_delete_secret").await?;
    Ok(state.mcp.delete_secret(server_id, key).await?)
}

/// 两栏凭据保存：多行（名称 + 类型 + 可选新值）与要删除的键。值只进钥匙串，返回不含值的状态。
/// 新增 / 删除条目会改配置里的引用，服务器回到「待信任」；只改值或类型不影响信任。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_save_credentials(
    state: State<'_, AppState>,
    server_id: String,
    rows: Vec<McpCredentialInput>,
    removed: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<McpSecretStatus>> {
    let _guard = account_write_guard(&state, &scope_token, "mcp_save_credentials").await?;
    Ok(state.mcp.save_credentials(server_id, rows, removed).await?)
}

/// 配置引用的与钥匙串里已有的专用密钥：名称、类型、来源、是否已保存（不含值）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_secret_status(
    state: State<'_, AppState>,
    server_id: String,
) -> CommandResult<Vec<McpSecretStatus>> {
    Ok(state.mcp.secret_status_of(server_id).await?)
}

/// 远程服务器 OAuth 登录 / 重新授权：系统浏览器打开授权页，等本机回调（最多 10 分钟），令牌只进钥匙串。
/// 只在入口校验账号作用域，不把写锁持有到网络等待结束；账号在登录期间切换时登录被中止、结果丢弃。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_oauth_login(
    state: State<'_, AppState>,
    server_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<McpOAuthStatus> {
    require_current_scope(&state, Some(&scope_token), "mcp_oauth_login")?;
    Ok(state.mcp.oauth_login(&server_id).await?)
}

/// OAuth 登出：尽力吊销令牌，删除钥匙串里的令牌与客户端注册，断开连接。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_oauth_logout(
    state: State<'_, AppState>,
    server_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<McpOAuthStatus> {
    require_current_scope(&state, Some(&scope_token), "mcp_oauth_logout")?;
    Ok(state.mcp.oauth_logout(&server_id).await?)
}

/// OAuth 登录状态（不含任何令牌值，不联网）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_oauth_status(
    state: State<'_, AppState>,
    server_id: String,
) -> CommandResult<McpOAuthStatus> {
    Ok(state.mcp.oauth_status(&server_id).await?)
}

/// stderr（已打码）、连接事件、最近 100 次调用。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_get_logs(state: State<'_, AppState>, server_id: String) -> CommandResult<McpLogs> {
    Ok(state.mcp.logs(server_id).await?)
}

/// 导出诊断 JSON（配置中的凭据已替换为占位），返回文件路径。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mcp_export_diagnostics(
    state: State<'_, AppState>,
    server_id: String,
) -> CommandResult<String> {
    Ok(state.mcp.export_diagnostics(server_id).await?)
}
