//! agent 浏览器设置 Tauri commands（设置页「agent 浏览器」分区）。
//!
//! 真相源在 `tap.db` 的 `tap_config`（见 `agent_browser::settings`）；本模块只是薄壳，读写在
//! [`super::agent_browser_settings_core`]（终端桥同用）。写入经
//! [`crate::agent_browser::service::set_login_mode`] 走与 agent 动作 `set_login_sharing` 相同的路径
//! （回写 Cookie → 关停进程 → 写设置 → 清理共享 profile），保证各处入口行为一致。

use super::agent_browser_settings_core::{self as settings_core, AgentBrowserSnapshot};
use crate::agent_browser::backend::BackendKind;
use crate::agent_browser::profile;
use crate::agent_browser::settings::LoginMode;
use crate::commands::error::CommandResult;
use crate::settings_core::SettingsInitiator;
use crate::state::{AccountScopeToken, AppState};
use serde::Serialize;
use tauri::State;

/// 设置页展示的 agent 浏览器状态。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentBrowserSettings {
    /// 登录态模式：自动共享 / 逐站询问 / 不共享。
    pub login_mode: LoginMode,
    /// `ask` 模式下已记住选择的站点数。
    pub remembered_sites: u32,
    /// 当前生效后端：`edge_cdp`（系统 Chromium 系浏览器 headless）、`webview2`（回落）
    /// 或 `webkit_hidden`（macOS 隐藏 WKWebView）。
    pub backend: BackendKind,
    /// CDP 后端实际启动的浏览器产品名（如 `Google Chrome`）；其它后端为 `None`。
    /// macOS 上 `edge_cdp` 可能是 Edge / Chrome / Brave 等任意一款，设置页据此显示。
    pub engine_name: Option<String>,
    /// 当前后端能否与内嵌浏览器同步 Cookie（`auto` / `ask` 的「内嵌浏览器」来源是否生效）。
    /// `webkit_hidden` 为 `false` 但通过共用默认 data store 共享，前端需结合 `backend` 判断。
    pub cookie_sync_supported: bool,
    /// 「询问」档能否提供「本机 Edge 登录态」来源（macOS 为 `false`）。
    pub system_edge_import_supported: bool,
    /// 「不共享」时 agent 独立身份能否跨重启保留（macOS 14 以下的 `webkit_hidden` 为 `false`）。
    pub isolated_identity_persistent: bool,
    /// 当前 profile 根目录（随模式切换）。
    pub profile_dir: String,
    /// 当前有 agent 浏览器会话的对话数。
    pub active_sessions: u32,
}

/// core 的状态补上 profile 目录（只有图形版显示），以及 mac 分支的后端能力字段
/// （引擎名、Cookie 同步、本机 Edge 导入、独立身份持久化，保护清单）。
async fn with_profile_dir(state: &AppState, snapshot: AgentBrowserSnapshot) -> AgentBrowserSettings {
    let (engine_name, cookie_sync_supported, isolated_identity_persistent) = {
        let guard = state.agent_browser.read().await;
        let backend = guard.backend();
        (
            backend.engine_name(),
            backend.supports_cookie_sync(),
            backend.isolated_identity_persistent(),
        )
    };
    AgentBrowserSettings {
        login_mode: snapshot.login_mode,
        remembered_sites: snapshot.remembered_sites,
        backend: snapshot.backend,
        engine_name,
        cookie_sync_supported,
        system_edge_import_supported:
            crate::agent_browser::system_edge::supported_on_this_platform(),
        isolated_identity_persistent,
        profile_dir: profile::edge_profile_root_for(
            &state.user_root(),
            snapshot.login_mode.shares_profile(),
        )
        .to_string_lossy()
        .to_string(),
        active_sessions: snapshot.active_sessions,
    }
}

/// 读取 agent 浏览器设置与引擎状态。
#[tauri::command]
#[specta::specta]
pub async fn agent_browser_settings_get(
    state: State<'_, AppState>,
) -> CommandResult<AgentBrowserSettings> {
    let snapshot = settings_core::get(&state).await;
    Ok(with_profile_dir(&state, snapshot).await)
}

/// 切换登录态模式（设置页入口；agent 侧入口是 Gateway `login_sharing`
/// 路由，两者共用服务层实现）。
#[tauri::command]
#[specta::specta]
pub async fn agent_browser_settings_set(
    state: State<'_, AppState>,
    login_mode: LoginMode,
    scope_token: AccountScopeToken,
) -> CommandResult<AgentBrowserSettings> {
    let snapshot =
        settings_core::set_login_mode(&state, &scope_token, login_mode, SettingsInitiator::Desktop)
            .await?;
    Ok(with_profile_dir(&state, snapshot).await)
}

/// 清空 `ask` 模式下记住的全部站点选择（之后每个站点会重新询问）。
#[tauri::command]
#[specta::specta]
pub async fn agent_browser_login_choices_clear(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<AgentBrowserSettings> {
    let snapshot =
        settings_core::clear_login_choices(&state, &scope_token, SettingsInitiator::Desktop)
            .await?;
    Ok(with_profile_dir(&state, snapshot).await)
}
