//! 代码托管账号快速接入命令（薄入口）：从 GitHub CLI / GitLab CLI 导入（Q333、Q-150）、
//! GitHub 设备码登录（Q335）。
//!
//! 先联网校验（不持账号写锁），再在 [`account_write_guard`] 下写 Keyring 与索引。导入的命令体在
//! `commands::forge_onboard_core`（与终端桥 `forge.onboard.cli_import` 共用，按数据表分派）。
//! 令牌只在宿主内存与 OS Keyring 之间流转，任何返回值、错误消息、日志都不含令牌。

use tauri::State;

use crate::commands::error::CommandResult;
use crate::commands::forge::map;
use crate::commands::forge_onboard_core::{self as core, ImportRequest};
use crate::commands::scope_guard::{account_write_guard, require_current_scope};
use crate::forge::codes;
use crate::forge::oauth::service as oauth_service;
use crate::forge::oauth::{ForgeOAuthPoll, ForgeOAuthStart};
use crate::forge::types::{ForgeAccountInfo, ForgeError, ForgePlatform};
use crate::state::{AccountScopeToken, AppState};

/// 按平台查导入表，读令牌并校验（不持锁），再在账号写锁下保存。
async fn import(
    state: &AppState,
    platform: ForgePlatform,
    request: ImportRequest<'_>,
    scope_token: &AccountScopeToken,
) -> CommandResult<ForgeAccountInfo> {
    let importer = core::importer(platform).ok_or_else(|| {
        map(ForgeError::new(
            codes::NOT_SUPPORTED,
            "这个平台没有可导入登录的命令行工具".into(),
        ))
    })?;
    require_current_scope(state, Some(scope_token), importer.operation)?;
    let prepared = core::prepare(state, importer, request).await.map_err(map)?;
    let _scope_guard = account_write_guard(state, scope_token, importer.operation).await?;
    core::save(prepared).map_err(map)
}

/// 从 GitHub CLI 导入账号（用户点击后才执行）：读 `gh auth token --hostname <主机> --no-refresh`，
/// 校验后在 Keyring 另存一份副本。`host` 是 github.com 或 GitHub Enterprise Server 的地址。
///
/// `reference` 为真是高级选项「跟随 GitHub CLI 登录」：存下来的令牌只当缓存，以后使用前向 gh 核对
/// （`forge::gh_reference`）。gh 给的是它自己定期更换的短期令牌时两种方式都不收，返回
/// `FORGE_GH_TOKEN_EXPIRING`。
#[tauri::command]
#[specta::specta]
pub async fn forge_gh_import(
    state: State<'_, AppState>,
    host: String,
    reference: bool,
    allow_insecure_http: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<ForgeAccountInfo> {
    let request = ImportRequest {
        host: &host,
        reference,
        allow_insecure_http,
    };
    import(&state, ForgePlatform::Github, request, &scope_token).await
}

/// 从 GitLab CLI 导入账号（用户点击后才执行）：只导用个人令牌登录的，校验后在 Keyring 另存一份副本。
/// glab 是用浏览器（OAuth）登录的返回 `FORGE_GLAB_TOKEN_EXPIRING`，不读它的令牌。
#[tauri::command]
#[specta::specta]
pub async fn forge_glab_import(
    state: State<'_, AppState>,
    host: String,
    allow_insecure_http: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<ForgeAccountInfo> {
    let request = ImportRequest {
        host: &host,
        reference: false,
        allow_insecure_http,
    };
    import(&state, ForgePlatform::Gitlab, request, &scope_token).await
}

/// 开始设备码登录（只开放 github.com；其它平台 / 主机返回 `FORGE_NOT_SUPPORTED`，前端改走个人令牌）。
/// 返回 user_code 与验证地址；宿主在后台按平台要求的间隔轮询。
#[tauri::command]
#[specta::specta]
pub async fn forge_oauth_start(
    state: State<'_, AppState>,
    platform: ForgePlatform,
    host: String,
    scope_token: AccountScopeToken,
) -> CommandResult<ForgeOAuthStart> {
    require_current_scope(&state, Some(&scope_token), "forge_oauth_start")?;
    oauth_service::start_device(&state, platform, &host).await
}

/// 查询设备码登录：还在等待返回 `completed = false`；完成时校验令牌、写入 Keyring 并返回账号。
/// 设备码过期 / 用户拒绝 / 已取消分别返回 `FORGE_OAUTH_EXPIRED` / `FORGE_OAUTH_DENIED` /
/// `FORGE_OAUTH_FLOW_NOT_FOUND`。
#[tauri::command]
#[specta::specta]
pub async fn forge_oauth_poll(
    state: State<'_, AppState>,
    flow_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<ForgeOAuthPoll> {
    require_current_scope(&state, Some(&scope_token), "forge_oauth_poll")?;
    oauth_service::status(&state, &scope_token, &flow_id).await
}

/// 取消设备码登录（停止后台轮询）；已结束或不存在时幂等。
#[tauri::command]
#[specta::specta]
pub async fn forge_oauth_cancel(state: State<'_, AppState>, flow_id: String) -> CommandResult<()> {
    oauth_service::cancel(&state, &flow_id);
    Ok(())
}
