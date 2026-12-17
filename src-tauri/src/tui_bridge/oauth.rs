//! 纯终端授权的桥方法（对齐稿 v2 §9.5，桥 1.4.0）：`plugin.oauth.*` 在 [`plugin`]，
//! `mcp.oauth.*` 在这里，`forge.oauth.*`、`cli.login.*`（设备码类）在 [`device`]。
//!
//! 只做包装，业务全在各领域的 `service`（`plugin::oauth::service`、`mcp::oauth::service`、
//! `forge::oauth::service`、`cli::catalog::login::service`），图形版命令也调同一批函数。flow 归哪条
//! 连接由 [`super::oauth_flows`] 记：了结只推给发起的连接，`cancel` / `complete_manual` 只认本连接
//! 发起的，连接断开时取消它发起的全部（[`on_disconnect`]）。
//!
//! 安全：`callback_url` 与 `secret` 不进错误文本；日志里只经 `security::redaction` 脱敏后出现
//! （[`log_manual`]、`plugin::log_secret_set`）。

#[path = "oauth_device.rs"]
mod device;
#[path = "oauth_plugin.rs"]
mod plugin;

use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::connection::Connection;
use super::mobile::keys::BUSY;
use super::mode::keys::BAD_PARAM;
use super::oauth_flows::{self as flows, Domain};
use super::oauth_text;
use super::protocol::{codes, methods, optional_str, required_str, BridgeError, BridgeResult};
use super::text::{self, localized};
use super::LOG_TARGET;
use crate::commands::error::SerializableError;
use crate::host::oauth_flow::{BrowserMode, ManualError};
use crate::mcp::oauth::service as mcp;
use crate::security::redaction::redact_callback_url;
use crate::state::{AccountScopeToken, AppState};

/// 归这里分派的方法名前缀。
const METHOD_PREFIXES: [&str; 4] = ["plugin.oauth.", "mcp.oauth.", "forge.oauth.", "cli.login."];

/// 本支在 `hello.host.capabilities` 里列的能力串（[`super::host_caps`] 汇总），字面值逐字照抄
/// tui `protocol/host_info.rs`，以后只增不改。
pub(super) const CAPABILITIES: [&str; 5] = [
    "plugin.oauth",
    "mcp.oauth",
    "forge.oauth",
    "cli.login",
    "oauth.manual_paste",
];

/// C10：`cli.login.start` 的 `run_yourself` 带 `exec`、有 `cli.login.recheck`，客户端可以在前台代跑
/// 终端类登录命令（[`super::host_caps`] 汇总；同样逐字照抄 tui `protocol/host_info.rs`）。
pub(super) const RUN_HERE_CAPABILITY: &str = "cli.login.run_here";

/// 参数名。
const PARAM_FLOW_ID: &str = "flow_id";
const PARAM_PLUGIN_ID: &str = "plugin_id";
const PARAM_CREDENTIAL_ID: &str = "credential_id";
const PARAM_SERVER_ID: &str = "server_id";
const PARAM_CALLBACK_URL: &str = "callback_url";
const PARAM_OPEN_BROWSER: &str = "open_browser";
const PARAM_QR: &str = "qr";

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    METHOD_PREFIXES
        .iter()
        .any(|prefix| method.starts_with(prefix))
}

pub(super) async fn dispatch(conn: &Arc<Connection>, method: &str, params: &Value) -> BridgeResult {
    let state = crate::host::app_state();
    match method {
        methods::PLUGIN_OAUTH_STATUS => plugin::status(state, params).await,
        methods::PLUGIN_OAUTH_BEGIN => plugin::begin(conn, state, params).await,
        methods::PLUGIN_OAUTH_COMPLETE_MANUAL => plugin::complete_manual(conn, state, params).await,
        methods::PLUGIN_OAUTH_CANCEL => cancel(conn, Domain::Plugin, params).await,
        methods::PLUGIN_OAUTH_CLIENT_SECRET_SET => plugin::client_secret_set(state, params).await,
        methods::PLUGIN_OAUTH_DISCONNECT => plugin::disconnect(state, params).await,
        methods::MCP_OAUTH_BEGIN => mcp_begin(conn, state, params).await,
        methods::MCP_OAUTH_COMPLETE_MANUAL => mcp_complete(conn, params),
        methods::MCP_OAUTH_CANCEL => cancel(conn, Domain::Mcp, params).await,
        methods::MCP_OAUTH_LOGOUT => mcp_logout(state, params).await,
        methods::FORGE_OAUTH_START => device::forge_start(conn, state, params).await,
        methods::FORGE_OAUTH_CANCEL => cancel(conn, Domain::Forge, params).await,
        methods::CLI_LOGIN_START => device::cli_start(conn, state, params).await,
        methods::CLI_LOGIN_CANCEL => cancel(conn, Domain::Cli, params).await,
        methods::CLI_LOGIN_RECHECK => device::cli_recheck(state, params).await,
        other => Err(localized(
            codes::UNKNOWN_METHOD,
            text::keys::UNKNOWN_METHOD,
            &[("method", other)],
        )),
    }
}

/// 连接断开：取消它发起的全部授权（没人看着的授权留着只会占着回环端口等到超时）。
pub(super) async fn on_disconnect(conn: &Arc<Connection>) {
    let taken = flows::take_all(conn);
    for (flow_id, domain) in &taken {
        cancel_in_service(*domain, flow_id).await;
    }
    if !taken.is_empty() {
        tracing::info!(
            target: LOG_TARGET,
            flows = taken.len(),
            "tui oauth flows cancelled on disconnect"
        );
    }
}

/// 让服务层取消；返回有没有这次授权。
async fn cancel_in_service(domain: Domain, flow_id: &str) -> bool {
    let state = crate::host::app_state();
    match domain {
        Domain::Plugin => crate::plugin::oauth::service::cancel(state, flow_id).await,
        Domain::Mcp => mcp::cancel(&state.mcp, flow_id),
        Domain::Forge => device::forge_cancel(state, flow_id),
        Domain::Cli => device::cli_cancel(flow_id),
    }
}

/// `*.cancel {flow_id}`：只取消本连接发起的；取消后不再推 `completed`。
async fn cancel(conn: &Arc<Connection>, domain: Domain, params: &Value) -> BridgeResult {
    let flow_id = required_str(params, PARAM_FLOW_ID)?;
    if !flows::take(conn, domain, flow_id) || !cancel_in_service(domain, flow_id).await {
        return Err(oauth_text::error(codes::OAUTH_FLOW_NOT_FOUND));
    }
    ok()
}

fn ok() -> BridgeResult {
    Ok(json!({ "ok": true }))
}

/// 推送里带的授权对象（`plugin_id` 等）。
fn target_of(pairs: &[(&str, &str)]) -> Map<String, Value> {
    pairs
        .iter()
        .map(|(key, value)| ((*key).to_owned(), Value::from(*value)))
        .collect()
}

/// 请求带了 `qr: true`（只对设备码类生效，见 `oauth_flows::flow_view`）。
fn wants_qr(params: &Value) -> bool {
    params.get(PARAM_QR).and_then(Value::as_bool) == Some(true)
}

fn browser_mode(params: &Value) -> Result<BrowserMode, BridgeError> {
    BrowserMode::from_param(optional_str(params, PARAM_OPEN_BROWSER)).ok_or_else(|| {
        localized(
            codes::BAD_REQUEST,
            BAD_PARAM,
            &[("name", PARAM_OPEN_BROWSER)],
        )
    })
}

/// 写操作签当前账号的作用域令牌（同 `mobile.rs`）；账号正在切换时没有。
fn scope_token(state: &AppState) -> Result<AccountScopeToken, BridgeError> {
    state
        .issue_account_scope_token()
        .ok_or_else(|| localized(codes::NOT_READY, BUSY, &[]))
}

fn host_error(error: impl Into<SerializableError>) -> BridgeError {
    oauth_text::host_error(error.into())
}

/// `complete_manual` 的两个参数；不是本连接发起的这一类授权当不存在。
fn manual_params<'a>(
    conn: &Arc<Connection>,
    domain: Domain,
    params: &'a Value,
) -> Result<(&'a str, &'a str), BridgeError> {
    let flow_id = required_str(params, PARAM_FLOW_ID)?;
    let callback_url = required_str(params, PARAM_CALLBACK_URL)?;
    if !flows::owned_by(conn, domain, flow_id) {
        return Err(oauth_text::error(codes::OAUTH_FLOW_NOT_FOUND));
    }
    Ok((flow_id, callback_url))
}

/// 记一笔粘贴结果（回调地址只记脱敏后的）并转成应答；错误文本里不带地址。
fn log_manual(
    domain: Domain,
    flow_id: &str,
    callback_url: &str,
    result: Result<(), ManualError>,
) -> BridgeResult {
    tracing::info!(
        target: LOG_TARGET,
        ?domain,
        flow_id,
        callback_url = %redact_callback_url(callback_url),
        accepted = result.is_ok(),
        "tui oauth callback pasted"
    );
    match result {
        Ok(()) => ok(),
        Err(ManualError::NotFound) => Err(oauth_text::error(codes::OAUTH_FLOW_NOT_FOUND)),
        Err(ManualError::Invalid) => Err(oauth_text::error(codes::OAUTH_MANUAL_INVALID)),
        Err(ManualError::Unsupported) => Err(oauth_text::manual_unsupported()),
    }
}

/// `server_id` 先按 id 找，再按名字找（`capabilities.list` 的 MCP 条目 `id` 是服务器名）；
/// 都不是就原样交给服务层报错。
fn resolve_server(servers: &[(&str, &str)], wanted: &str) -> String {
    servers
        .iter()
        .find(|(id, _)| *id == wanted)
        .or_else(|| servers.iter().find(|(_, name)| *name == wanted))
        .map_or_else(|| wanted.to_owned(), |(id, _)| (*id).to_owned())
}

pub(super) async fn mcp_server_id(state: &AppState, wanted: &str) -> String {
    let servers = crate::commands::mcp::mcp_list_servers_inner(state)
        .await
        .unwrap_or_default();
    let pairs: Vec<(&str, &str)> = servers
        .iter()
        .map(|server| (server.id.as_str(), server.name.as_str()))
        .collect();
    resolve_server(&pairs, wanted)
}

async fn mcp_begin(conn: &Arc<Connection>, state: &AppState, params: &Value) -> BridgeResult {
    let server = required_str(params, PARAM_SERVER_ID)?;
    let mode = browser_mode(params)?;
    let server_id = mcp_server_id(state, server).await;
    let flow = mcp::begin(&state.mcp, &server_id, mode)
        .await
        .map_err(host_error)?;
    let flow_id = flow.flow_id.clone();
    let (view, done) = flows::flow_view(Domain::Mcp, flow, false);
    let target = target_of(&[(PARAM_SERVER_ID, server)]);
    flows::track(conn, Domain::Mcp, &flow_id, target, done);
    Ok(view)
}

fn mcp_complete(conn: &Arc<Connection>, params: &Value) -> BridgeResult {
    let (flow_id, callback_url) = manual_params(conn, Domain::Mcp, params)?;
    let result = mcp::complete_manual(flow_id, callback_url);
    log_manual(Domain::Mcp, flow_id, callback_url, result)
}

async fn mcp_logout(state: &AppState, params: &Value) -> BridgeResult {
    let server = required_str(params, PARAM_SERVER_ID)?;
    let server_id = mcp_server_id(state, server).await;
    mcp::logout(&state.mcp, &server_id)
        .await
        .map_err(host_error)?;
    ok()
}

#[cfg(test)]
#[path = "oauth_tests.rs"]
mod tests;
