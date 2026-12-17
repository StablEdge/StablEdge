//! 能力页「CLI」标签的命令（W4a，契约 `w4a-cli-contract.md` §1）。薄入口：写命令先过账号作用域守卫，
//! 再转给 [`crate::cli::service`]；写成功后由服务层广播 `cli_catalog_changed`。
//!
//! 写命令都带 `scope_token`：账号切换期间拒绝写入，防止把 A 账号的登记写进 B 账号的目录。

#[cfg(feature = "gui")]
use crate::cli::events::catalog_changed;
use crate::cli::service;
use crate::cli::types::CliToolEntry;
#[cfg(feature = "gui")]
use crate::cli::types::{CliAvailableTool, CliToolInput, CliToolPatch};
use crate::commands::error::CommandResult;
#[cfg(feature = "gui")]
use crate::commands::scope_guard::account_write_guard;
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

/// 全部登记条目（按名称排序）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cli_list(state: State<'_, AppState>) -> CommandResult<Vec<CliToolEntry>> {
    cli_list_inner(&state).await
}

/// [`cli_list`] 的主体（不带 tauri 类型，终端桥直接调）。
pub async fn cli_list_inner(state: &AppState) -> CommandResult<Vec<CliToolEntry>> {
    Ok(service::list(&state.user_root())?)
}

/// 可用 CLI（已启用，且已安装或 npx 按需下载）：F17「已装载 › 全部」用，与 `/secure/cli/index` 同一个筛选函数。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cli_list_available(
    state: State<'_, AppState>,
) -> CommandResult<Vec<CliAvailableTool>> {
    Ok(service::list_available(&state.user_root())?)
}

/// 扫描常见 CLI，找到的合并进登记表（新条目默认不启用）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cli_scan(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<CliToolEntry>> {
    let _guard = account_write_guard(&state, &scope_token, "cli_scan").await?;
    Ok(service::scan(&state.user_root(), &catalog_changed).await?)
}

/// 手动添加；没给 path 时按 name 在 PATH 里找，并检测一次。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cli_add(
    state: State<'_, AppState>,
    input: CliToolInput,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<CliToolEntry>> {
    let _guard = account_write_guard(&state, &scope_token, "cli_add").await?;
    Ok(service::add(&state.user_root(), input, &catalog_changed).await?)
}

/// 修改用途说明、密钥变量名，或当前来源下的 path / npx spec（改了会重新检测；跨来源拒绝）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cli_update(
    state: State<'_, AppState>,
    name: String,
    input: CliToolPatch,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<CliToolEntry>> {
    let _guard = account_write_guard(&state, &scope_token, "cli_update").await?;
    Ok(service::update(&state.user_root(), &name, input, &catalog_changed).await?)
}

/// 启用 / 停用。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cli_set_enabled(
    state: State<'_, AppState>,
    name: String,
    enabled: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<CliToolEntry>> {
    let _guard = account_write_guard(&state, &scope_token, "cli_set_enabled").await?;
    Ok(service::set_enabled(&state.user_root(), &name, enabled, &catalog_changed).await?)
}

/// 从登记表删除（不卸载程序，也不删钥匙串里的密钥）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cli_remove(
    state: State<'_, AppState>,
    name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<CliToolEntry>> {
    let _guard = account_write_guard(&state, &scope_token, "cli_remove").await?;
    Ok(service::remove(&state.user_root(), &name, &catalog_changed).await?)
}

/// 重新检测一个（`name`）或全部（`None`）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn cli_redetect(
    state: State<'_, AppState>,
    name: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<CliToolEntry>> {
    let _guard = account_write_guard(&state, &scope_token, "cli_redetect").await?;
    Ok(service::redetect(&state.user_root(), name.as_deref(), &catalog_changed).await?)
}
