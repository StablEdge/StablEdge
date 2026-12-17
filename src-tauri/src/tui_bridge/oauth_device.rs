//! `forge.oauth.*`、`cli.login.*`：设备码类授权（只做包装，业务在 `forge::oauth::service` 与
//! `cli::catalog::login::service`）。请求带 `qr: true` 时附二维码矩阵（`oauth_flows::flow_view`）。
//!
//! - `forge.oauth.start {host?}`：不给 `host` 用宿主配置里的默认托管平台（服务层定，桥不写任何
//!   一家）；一家都没有时同步回 `TUI_BRIDGE_OAUTH_NO_DEFAULT_FORGE`；
//! - `cli.login.start {entry_id}`：`entry_id` 认目录条目 id，也认 `capabilities.list` 里 CLI 条目的
//!   `id`（登记的工具名，见 `capabilities_oauth::catalog_id_of`）。终端类登录宿主不代跑，只回
//!   `run_yourself`。带 `step: "setup"`（能力 `cli.login.setup`，D3）时只回首次初始化那条命令的
//!   `run_yourself`（同样不代跑），条目没有初始化步骤回 `TUI_BRIDGE_CLI_SETUP_UNAVAILABLE`。
//!   `run_yourself.exec`（能力 `cli.login.run_here`，C10）是客户端前台代跑用的 program / args / 环境 / cwd，
//!   只从目录条目生成；请求里只认 `entry_id`、`step`、`qr`，别的参数（`argv` 之类）一律不看；
//! - `cli.login.recheck {entry_id}`：客户端跑完后重新查一次，回 `{state, account?, logged_in}`。

use std::sync::Arc;

use serde_json::{json, Value};

use super::super::capabilities_oauth::catalog_id_of;
use super::super::capabilities_shape::kinds;
use super::super::connection::Connection;
use super::super::manage::text_keys;
use super::super::mode::keys::BAD_PARAM;
use super::super::oauth_flows::{self as flows, Domain};
use super::super::oauth_text;
use super::super::protocol::{codes, optional_str, required_str, BridgeError, BridgeResult};
use super::super::text::localized;
use super::{host_error, scope_token, target_of, wants_qr};
use crate::cli::catalog::exec::TerminalEnv;
use crate::cli::catalog::login::service::{self as cli, CliFlowStarted, Recheck, RunYourself};
use crate::cli::catalog::types::{CliAuthState, CliAuthStatus};
use crate::commands::scope_guard::account_write_guard;
use crate::forge::oauth::service::{self as forge, ForgeFlowStarted, StartError};
use crate::state::AppState;

/// scope 守卫里记的操作名（区别于图形版命令）。
const OP_CLI_LOGIN: &str = "tui_cli_catalog_login";
const OP_CLI_LOGIN_RECHECK: &str = "tui_cli_login_recheck";
const PARAM_HOST: &str = "host";
const PARAM_ENTRY_ID: &str = "entry_id";
const PARAM_STEP: &str = "step";
/// `step` 只认这一个值；不带 `step` 是登录。
const STEP_SETUP: &str = "setup";

/// 请求是不是首次初始化；`step` 给了别的值是参数错（不能当成登录悄悄开始）。
fn is_setup(params: &Value) -> Result<bool, BridgeError> {
    match optional_str(params, PARAM_STEP) {
        None => Ok(false),
        Some(STEP_SETUP) => Ok(true),
        Some(_) => Err(localized(
            codes::BAD_REQUEST,
            BAD_PARAM,
            &[("name", PARAM_STEP)],
        )),
    }
}

/// `cli.login.start` 的请求里宿主认的全部参数（`qr` 另由 [`wants_qr`] 看）。
#[derive(Debug, PartialEq, Eq)]
struct LoginRequest<'a> {
    entry_id: &'a str,
    setup: bool,
}

fn login_request(params: &Value) -> Result<LoginRequest<'_>, BridgeError> {
    Ok(LoginRequest {
        entry_id: required_str(params, PARAM_ENTRY_ID)?,
        setup: is_setup(params)?,
    })
}

fn run_yourself_view(run: RunYourself) -> Value {
    let RunYourself {
        program,
        args,
        command_line,
        env,
    } = run;
    let TerminalEnv { remove, set, cwd } = env;
    let exec = json!({
        "program": program.as_str(),
        "args": args.as_slice(),
        "env_remove": remove,
        "env": set,
        "cwd": cwd.to_string_lossy(),
    });
    json!({
        "run_yourself": {
            "program": program,
            "args": args,
            "command_line": command_line,
            "exec": exec,
        },
    })
}

/// `cli.login.recheck` 的应答：`state` 同图形版 `CliAuthState`（snake_case），有账号显示名才带 `account`。
fn recheck_view(status: &CliAuthStatus) -> Value {
    let mut view = json!({
        "state": status.state,
        "logged_in": status.state == CliAuthState::LoggedIn,
    });
    if let Some(account) = &status.account_label {
        view["account"] = Value::from(account.as_str());
    }
    view
}

pub(super) async fn forge_start(
    conn: &Arc<Connection>,
    state: &'static AppState,
    params: &Value,
) -> BridgeResult {
    let token = scope_token(state)?;
    let started = forge::start(state, optional_str(params, PARAM_HOST), token)
        .await
        .map_err(|error| match error {
            StartError::NoDefault => oauth_text::error(codes::OAUTH_NO_DEFAULT_FORGE),
            StartError::Host(error) => host_error(error),
        })?;
    let ForgeFlowStarted { flow, host } = started;
    let flow_id = flow.flow_id.clone();
    let (mut view, done) = flows::flow_view(Domain::Forge, flow, wants_qr(params));
    view[PARAM_HOST] = Value::from(host.as_str());
    flows::track(
        conn,
        Domain::Forge,
        &flow_id,
        target_of(&[(PARAM_HOST, &host)]),
        done,
    );
    Ok(view)
}

/// 停止后台轮询（服务层幂等，没有返回值）。
pub(super) fn forge_cancel(state: &AppState, flow_id: &str) -> bool {
    forge::cancel(state, flow_id);
    true
}

/// `entry_id` → 目录条目 id：本身就是条目 id 的直接用，否则按登记的工具名找。
async fn catalog_id(state: &AppState, entry_id: &str) -> String {
    if crate::cli::catalog::find(entry_id).is_ok() {
        return entry_id.to_owned();
    }
    let tools = crate::commands::cli::cli_list_inner(state)
        .await
        .unwrap_or_default();
    let registered = tools
        .iter()
        .find(|tool| tool.name == entry_id)
        .and_then(|tool| tool.catalog_id.as_deref());
    catalog_id_of(entry_id, registered).unwrap_or_else(|| entry_id.to_owned())
}

pub(super) async fn cli_start(
    conn: &Arc<Connection>,
    state: &AppState,
    params: &Value,
) -> BridgeResult {
    let LoginRequest { entry_id, setup } = login_request(params)?;
    let token = scope_token(state)?;
    let _guard = account_write_guard(state, &token, OP_CLI_LOGIN)
        .await
        .map_err(host_error)?;
    let catalog_id = catalog_id(state, entry_id).await;
    if setup {
        return match cli::setup(&state.user_root(), &catalog_id).map_err(host_error)? {
            Some(run) => Ok(run_yourself_view(run)),
            None => Err(localized(
                super::super::protocol::manage::codes::CLI_SETUP_UNAVAILABLE,
                text_keys::CLI_SETUP_UNAVAILABLE,
                &[],
            )),
        };
    }
    let started = cli::start(&state.user_root(), &catalog_id)
        .await
        .map_err(host_error)?;
    match started {
        CliFlowStarted::RunYourself(run) => Ok(run_yourself_view(run)),
        CliFlowStarted::Device(flow) => {
            let flow_id = flow.flow_id.clone();
            let (view, done) = flows::flow_view(Domain::Cli, flow, wants_qr(params));
            let target = target_of(&[(PARAM_ENTRY_ID, entry_id)]);
            flows::track(conn, Domain::Cli, &flow_id, target, done);
            Ok(view)
        }
    }
}

/// 结束宿主侧的等待；不存在或已结束返回 `false`。
pub(super) fn cli_cancel(flow_id: &str) -> bool {
    cli::cancel(flow_id)
}

/// 客户端前台跑完登录命令后重新查状态：发一次 `cli_catalog_changed`（图形版跟着刷新），再广播
/// `manage_changed {kind: cli}`（别的终端连接的管理面板跟着刷新）。
pub(super) async fn cli_recheck(state: &AppState, params: &Value) -> BridgeResult {
    let entry_id = required_str(params, PARAM_ENTRY_ID)?;
    let token = scope_token(state)?;
    let _guard = account_write_guard(state, &token, OP_CLI_LOGIN_RECHECK)
        .await
        .map_err(host_error)?;
    let catalog_id = catalog_id(state, entry_id).await;
    let notify = crate::cli::events::catalog_changed;
    let rechecked = cli::recheck(&state.user_root(), &catalog_id, &notify)
        .await
        .map_err(host_error)?;
    match rechecked {
        Recheck::Status(status) => {
            super::super::manage::notify_changed(kinds::CLI, Some(entry_id));
            Ok(recheck_view(&status))
        }
        Recheck::NotTerminal => Err(localized(
            codes::CLI_LOGIN_NOT_TERMINAL,
            text_keys::CLI_NOT_TERMINAL,
            &[],
        )),
    }
}

#[cfg(test)]
#[path = "oauth_device_tests.rs"]
mod tests;
