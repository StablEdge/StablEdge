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
    /// 当前生效后端：`edge_cdp`（系统 Edge headless）、`chrome_cdp`（Linux 上的 Google Chrome）或 `webview2`（回落）。
    pub backend: BackendKind,
    /// 当前 profile 根目录（随模式切换）。
    pub profile_dir: String,
    /// 当前有 agent 浏览器会话的对话数。
    pub active_sessions: u32,
}

/// core 的状态补上 profile 目录（只有图形版显示）。
fn with_profile_dir(state: &AppState, snapshot: AgentBrowserSnapshot) -> AgentBrowserSettings {
    AgentBrowserSettings {
        login_mode: snapshot.login_mode,
        remembered_sites: snapshot.remembered_sites,
        backend: snapshot.backend,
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
    Ok(with_profile_dir(&state, snapshot))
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
    Ok(with_profile_dir(&state, snapshot))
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
    Ok(with_profile_dir(&state, snapshot))
}
