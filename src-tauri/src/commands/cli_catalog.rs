//! 能力页「推荐」区的命令（0.4.7 P2，方案 §2.1～§2.4）：官方 CLI / 远程 MCP 推荐目录、一键安装、
//! 登录与登录状态。薄入口，业务在 [`crate::cli::catalog`]（登录经 `login::service`，与终端桥共用）。
//!
//! - 安装与登录是用户在界面上点的（用户确认即授权，不签 Agent 审批票据），都带 `scope_token`：
//!   账号切换期间拒绝，防止把 A 账号的登记写进 B 账号的目录；
//! - 安装写登记表后广播 `cli_catalog_changed`，登录状态变化广播 `cli_auth_changed`；
//! - 远程 MCP 条目只出现在列表里，登录走 P2b 的 MCP OAuth 命令。

use crate::cli::catalog::login::service as login_service;
use crate::cli::catalog::types::{
    CliAuthStatus, CliCatalogInstallResult, CliCatalogPlanView, CliCatalogView, CliLoginStarted,
    CliLoginStep,
};
use crate::cli::catalog::{install, view};
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

/// 推荐目录全部条目（含本机登记情况）。
#[tauri::command]
#[specta::specta]
pub async fn cli_catalog_list(state: State<'_, AppState>) -> CommandResult<Vec<CliCatalogView>> {
    Ok(view::list(&state.user_root())?)
}

/// 一键安装前展示的计划：程序、参数、来源、锁定版本、风险码（只算不执行）。
#[tauri::command]
#[specta::specta]
pub async fn cli_catalog_plan(
    state: State<'_, AppState>,
    catalog_id: String,
) -> CommandResult<CliCatalogPlanView> {
    Ok(install::plan_by_id(&state.user_root(), &catalog_id)?)
}

/// 一键安装并登记为启用、记 `catalog_id`；已装好受支持版本时只绑定不重装。
#[tauri::command]
#[specta::specta]
pub async fn cli_catalog_install(
    state: State<'_, AppState>,
    catalog_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<CliCatalogInstallResult> {
    let _guard = account_write_guard(&state, &scope_token, "cli_catalog_install").await?;
    Ok(install::install_by_id(&state.user_root(), &catalog_id).await?)
}

/// 查一次登录状态（跑只读状态命令；登录进行中直接返回 `logging_in`）。
#[tauri::command]
#[specta::specta]
pub async fn cli_catalog_status(
    state: State<'_, AppState>,
    catalog_id: String,
) -> CommandResult<CliAuthStatus> {
    Ok(login_service::status(&state.user_root(), &catalog_id).await?)
}

/// 开始登录（`step=setup` 为首次初始化）：设备码类返回授权链接，终端类打开登录窗口。
#[tauri::command]
#[specta::specta]
pub async fn cli_catalog_login(
    state: State<'_, AppState>,
    catalog_id: String,
    step: Option<CliLoginStep>,
    scope_token: AccountScopeToken,
) -> CommandResult<CliLoginStarted> {
    let _guard = account_write_guard(&state, &scope_token, "cli_catalog_login").await?;
    let step = step.unwrap_or_default();
    Ok(login_service::login(&state.user_root(), &catalog_id, step).await?)
}

/// 结束宿主侧的登录等待（P8 H6）：设备码类停止后台轮询，终端类只停止等待（关不了用户的窗口）。
/// 结束后照常重新查一次登录状态并广播 `cli_auth_changed`；没有在等的登录时什么都不做。
#[tauri::command]
#[specta::specta]
pub async fn cli_catalog_login_cancel(
    state: State<'_, AppState>,
    catalog_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _guard = account_write_guard(&state, &scope_token, "cli_catalog_login_cancel").await?;
    Ok(login_service::cancel_entry(&catalog_id)?)
}
