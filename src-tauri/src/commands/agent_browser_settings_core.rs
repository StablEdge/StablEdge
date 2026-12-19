//! Agent 浏览器设置的业务入口（C9）：图形版 `agent_browser_settings_*` 命令与终端桥
//! `agent_browser.*` 都调这里。两种构建都编（图形版命令只是薄壳）。
//!
//! 写入经 [`service::set_login_mode`]，与 agent 动作 `set_login_sharing` 同一路径；写守卫同图形版
//! （[`account_write_guard`]，操作名也同图形版）。
//!
//! [`AgentBrowserSnapshot`] 不含 profile 目录：本机路径不进终端，图形版壳自己补上。
//!
//! 写成后发 `settings_changed{section: "browser"}`（字段名见 [`changed_fields`]；保管箱的增删在
//! `browser_credential_core` 里发同一个 section）。

use serde::Serialize;

use crate::agent_browser::backend::BackendKind;
use crate::agent_browser::settings::LoginMode;
use crate::agent_browser::{service, settings};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::settings_core::{notify, SettingsInitiator};
use crate::state::{AccountScopeToken, AppState};
use crate::tui_bridge::protocol_settings_write::sections;

/// `settings_changed{section: "browser"}` 的字段名（前两个同 [`AgentBrowserSnapshot`] 的字段）。
pub mod changed_fields {
    /// 登录态模式。
    pub const LOGIN_MODE: &str = "login_mode";
    /// `ask` 模式下记住的站点选择。
    pub const REMEMBERED_SITES: &str = "remembered_sites";
    /// 密码保管箱的条目（增、改、删）。
    pub const VAULT: &str = "vault";
}

/// 发 `settings_changed{section: "browser"}`（保管箱的写入也调这里）。
pub(crate) fn notify_changed(field: &str, initiator: SettingsInitiator) {
    notify::changed_in_host(sections::BROWSER, &[field], initiator);
}

pub mod codes {
    /// 读写 agent 浏览器设置失败。
    pub const SETTINGS_FAILED: &str = "AGENT_BROWSER_SETTINGS_FAILED";
}

/// scope 守卫里记的操作名（与图形版命令相同）。
const OP_SET: &str = "agent_browser_settings_set";
const OP_CLEAR: &str = "agent_browser_login_choices_clear";

/// agent 浏览器的设置与引擎状态（终端桥直接序列化，字段 snake_case）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct AgentBrowserSnapshot {
    /// 登录态模式：自动共享 / 逐站询问 / 不共享。
    pub login_mode: LoginMode,
    /// `ask` 模式下已记住选择的站点数。
    pub remembered_sites: u32,
    /// 当前生效后端。
    pub backend: BackendKind,
    /// 当前有 agent 浏览器会话的对话数。
    pub active_sessions: u32,
}

/// 读取设置与引擎状态。
pub async fn get(state: &AppState) -> AgentBrowserSnapshot {
    let user_root = state.user_root();
    let (backend, active_sessions) = {
        let guard = state.agent_browser.read().await;
        (guard.backend().kind(), guard.session_threads().len() as u32)
    };
    AgentBrowserSnapshot {
        login_mode: settings::read_login_mode(&user_root),
        remembered_sites: settings::read_site_choices(&user_root).len() as u32,
        backend,
        active_sessions,
    }
}

/// 认得的登录态模式取值（同 `tap_config` 里存的字符串）。
pub fn parse_login_mode(raw: &str) -> Option<LoginMode> {
    LoginMode::parse(raw)
}

fn failed(operation: &str, error: impl std::fmt::Display) -> SerializableError {
    SerializableError::internal(
        codes::SETTINGS_FAILED,
        format!("{operation} failed: {error}"),
    )
}

/// 切换登录态模式，返回切换后的状态。
pub async fn set_login_mode(
    state: &AppState,
    scope_token: &AccountScopeToken,
    login_mode: LoginMode,
    initiator: SettingsInitiator,
) -> CommandResult<AgentBrowserSnapshot> {
    let _scope_guard = account_write_guard(state, scope_token, OP_SET).await?;
    tracing::debug!(target: "stabledge::agent_browser", cmd = OP_SET, ?login_mode);
    // 设置页在不提供这一档的系统上不画它；这里兜住绕过界面直接调命令（或终端桥）的情形。
    if !login_mode.offered(settings::PER_SITE_ASK_OFFERED) {
        return Err(SerializableError::validation(format!(
            "{OP_SET}: this login mode is not offered on this system"
        )));
    }
    service::set_login_mode(&state.agent_browser, login_mode)
        .await
        .map_err(|error| failed(OP_SET, error))?;
    notify_changed(changed_fields::LOGIN_MODE, initiator);
    Ok(get(state).await)
}

/// 清空 `ask` 模式下记住的全部站点选择（之后每个站点会重新询问）。
pub async fn clear_login_choices(
    state: &AppState,
    scope_token: &AccountScopeToken,
    initiator: SettingsInitiator,
) -> CommandResult<AgentBrowserSnapshot> {
    let _scope_guard = account_write_guard(state, scope_token, OP_CLEAR).await?;
    settings::clear_site_choices(&state.user_root()).map_err(|error| failed(OP_CLEAR, error))?;
    notify_changed(changed_fields::REMEMBERED_SITES, initiator);
    Ok(get(state).await)
}

#[cfg(test)]
#[path = "agent_browser_settings_core_tests.rs"]
mod tests;
