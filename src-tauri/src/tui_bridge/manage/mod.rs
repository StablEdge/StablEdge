//! 能力管理与设置面板的桥方法（方案 C t1c / t1d / t1e），常量在 `protocol::manage`。
//!
//! 分派：`routes.rs` 把 [`handles`] 认下的方法交给 [`dispatch`]，排在 `oauth` 后面，所以
//! `plugin.oauth.*` / `mcp.oauth.*` / `cli.login.*` 照旧归授权那一支。这里再按前缀分：
//!
//! - 本支（t1c）：`manage.*`、`skill.*`、`mcp.*`、`cli.*`；
//! - [`connect`]（t1d）：`connect.*`、`channel.*`、`plugin.*`；
//! - [`sync`]（t1e）：`issue_sync.*`、`intake.*`、`ext_source.*`、`secret_env.group.*`、`schedules.*`；
//! - [`team_collab`]（支7a）：`collab.*`（同事目录、同事消息、同事任务；个人版没有）。
//!
//! [`issues`]（支 7b：`issues.*`、`questions.*`、`dispatch_allowlist.*`）借本文件的参数、确认、透传工具，
//! 但不归这里分派：`routes.rs` 链尾、`host_caps.rs` 的 SECTIONS 末尾直接问它。
//!
//! 子模块各自声明前缀（`METHOD_PREFIXES`）和能力串（`capabilities()`），本文件只汇总、不替它们列。
//! 没做的方法一律回 `TUI_BRIDGE_UNKNOWN_METHOD`（[`unsupported`]），客户端当作这项功能不可用。
//!
//! 本支的写操作照 `mobile.rs`：签当前账号的作用域令牌（账号切换中回 `TUI_BRIDGE_NOT_READY`），再过
//! `account_write_guard`（[`write_guard`]）；成功后广播 `manage_changed`（[`notify_changed`]）。
//! 服务层的错误码原样透传（[`host_error`]）。

/// 保管箱与 Agent 浏览器设置（C9）：不归 [`handles`]，`routes.rs` 在链尾单独问。
pub(super) mod browser;
mod cli;
mod cli_catalog;
mod connect;
pub(super) mod issues;
mod mcp;
mod mcp_config;
mod skills;
mod sync;
pub(super) mod team_collab;
mod views;

use std::sync::Arc;

use serde_json::{json, Value};
use tokio::sync::RwLockReadGuard;

use super::connection::Connection;
use super::mobile::keys::BUSY;
use super::mode::keys::BAD_PARAM;
use super::protocol::manage::{events, methods};
use super::protocol::{codes, BridgeError, BridgeResult};
use super::text::{keys, localized};
use crate::commands::error::SerializableError;
use crate::commands::scope_guard::account_write_guard;
use crate::state::AppState;

/// 本支自己分派的方法名前缀。
const OWN_PREFIXES: &[&str] = &["manage.", "skill.", "mcp.", "cli."];

/// 本支在 `hello.host.capabilities` 里声明的能力串（字面值与 tui `protocol/host_info.rs` 逐字一致）。
const OWN_CAPABILITIES: [&str; 7] = [
    "manage.list",
    "skill.manage",
    "mcp.manage",
    "mcp.config",
    "cli.manage",
    "cli.login.setup",
    super::protocol::cli_catalog::capabilities::CATALOG,
];

/// 本支自己的文案键（不往 `text.rs` 里加）。
pub(super) mod text_keys {
    pub const CONFIRM_REQUIRED: &str = "tui:bridge.manage.confirmRequired";
    pub const CLI_SETUP_UNAVAILABLE: &str = "tui:bridge.cli.setupUnavailable";
    /// `cli.login.recheck` 的条目在目录里但没有 CLI 登录（`TUI_BRIDGE_CLI_LOGIN_NOT_TERMINAL`）。
    pub const CLI_NOT_TERMINAL: &str = "tui:bridge.cli.notTerminal";
}

/// 参数名。
const PARAM_ENABLED: &str = "enabled";
const PARAM_CONFIRM: &str = "confirm";
const PARAM_KIND: &str = "kind";
const PARAM_ID: &str = "id";

fn has_prefix(method: &str, prefixes: &[&str]) -> bool {
    prefixes.iter().any(|prefix| method.starts_with(prefix))
}

/// 这个方法归不归管理面分派（`routes.rs` 在授权分派之后问）。
pub(super) fn handles(method: &str) -> bool {
    has_prefix(method, OWN_PREFIXES)
        || has_prefix(method, connect::METHOD_PREFIXES)
        || has_prefix(method, sync::METHOD_PREFIXES)
        || team_collab::handles(method)
}

/// 管理面在 `hello.host.capabilities` 里声明的能力串（本支、t1d、t1e、支7a 依次）。
pub(super) fn capabilities() -> Vec<&'static str> {
    let mut list = OWN_CAPABILITIES.to_vec();
    list.extend(connect::capabilities());
    list.extend(sync::capabilities());
    list.extend(team_collab::capabilities());
    list
}

pub(super) async fn dispatch(conn: &Arc<Connection>, method: &str, params: &Value) -> BridgeResult {
    if has_prefix(method, connect::METHOD_PREFIXES) {
        return connect::dispatch(conn, method, params).await;
    }
    if has_prefix(method, sync::METHOD_PREFIXES) {
        return sync::dispatch(conn, method, params).await;
    }
    if team_collab::handles(method) {
        return team_collab::dispatch(conn, method, params).await;
    }
    let state = crate::host::app_state();
    match method {
        methods::MANAGE_LIST => views::list(state, params).await,
        methods::SKILL_SET_ENABLED => skills::set_enabled(state, params).await,
        methods::MCP_UPSERT => mcp_config::upsert(state, params).await,
        methods::MCP_DELETE => mcp_config::delete(state, params).await,
        methods::MCP_SECRET_SET => mcp_config::secret_set(state, params).await,
        methods::MCP_SECRET_DELETE => mcp_config::secret_delete(state, params).await,
        method if method.starts_with(mcp::PREFIX) => mcp::dispatch(state, method, params).await,
        method if method.starts_with(cli::PREFIX) => cli::dispatch(state, method, params).await,
        other => Err(unsupported(other)),
    }
}

/// 写操作：签作用域令牌并拿住写锁（网络 I/O 长的操作别用它，见 [`check_scope`]）。
pub(super) async fn write_guard<'a>(
    state: &'a AppState,
    operation: &'static str,
) -> Result<RwLockReadGuard<'a, ()>, BridgeError> {
    let token = scope_token(state)?;
    account_write_guard(state, &token, operation)
        .await
        .map_err(host_error)
}

/// 只核对作用域、不持锁：要走网络的写操作用（`scope_guard.rs` 要求不在网络 I/O 期间持锁）。
pub(super) fn check_scope(state: &AppState, operation: &'static str) -> Result<(), BridgeError> {
    let token = scope_token(state)?;
    crate::commands::scope_guard::require_current_scope(state, Some(&token), operation)
        .map_err(host_error)
}

pub(super) fn scope_token(
    state: &AppState,
) -> Result<crate::state::AccountScopeToken, BridgeError> {
    state
        .issue_account_scope_token()
        .ok_or_else(|| localized(codes::NOT_READY, BUSY, &[]))
}

/// 服务层错误原样透传（code 和 message 不变）。
pub(super) fn host_error(error: impl Into<SerializableError>) -> BridgeError {
    BridgeError::from(error.into())
}

/// 参数不合法（带参数名）。
pub(super) fn bad_param(name: &str) -> BridgeError {
    localized(codes::BAD_REQUEST, BAD_PARAM, &[("name", name)])
}

/// 必填的布尔参数。
pub(super) fn required_bool(params: &Value, name: &str) -> Result<bool, BridgeError> {
    params
        .get(name)
        .and_then(Value::as_bool)
        .ok_or_else(|| bad_param(name))
}

/// `enabled` 参数（启停类方法共用）。
pub(super) fn enabled_param(params: &Value) -> Result<bool, BridgeError> {
    required_bool(params, PARAM_ENABLED)
}

/// 破坏性操作要 `confirm: true`，否则回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
pub(super) fn require_confirm(params: &Value) -> Result<(), BridgeError> {
    if params.get(PARAM_CONFIRM).and_then(Value::as_bool) == Some(true) {
        return Ok(());
    }
    Err(localized(
        super::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED,
        text_keys::CONFIRM_REQUIRED,
        &[],
    ))
}

/// 写操作成功后广播 `manage_changed {kind, id?}`。
pub(super) fn notify_changed(kind: &str, id: Option<&str>) {
    let mut data = json!({ PARAM_KIND: kind });
    if let Some(id) = id {
        data[PARAM_ID] = Value::from(id);
    }
    super::broadcast::publish(events::MANAGE_CHANGED, data);
}

/// 服务层结果转 JSON（序列化不会失败的 DTO；万一失败当没有数据）。
pub(super) fn to_json<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap_or_default()
}

/// 「方法不支持」：复用桥的 `TUI_BRIDGE_UNKNOWN_METHOD`，子模块的桩和没认下的方法都回它。
pub(super) fn unsupported(method: &str) -> BridgeError {
    localized(
        codes::UNKNOWN_METHOD,
        keys::UNKNOWN_METHOD,
        &[("method", method)],
    )
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
