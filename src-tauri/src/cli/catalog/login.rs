//! 登录流程（§2.4）：用户在界面点「登录」触发，两种方式由条目数据决定，代码不按供应商分支。
//!
//! - 设备码：后台跑 `start`（叠加 `run_env`），从 JSON 输出取授权链接和设备码，只把 https 授权链接
//!   交给前端（前端用系统浏览器打开）；设备码只在内存里，交给后台的 `poll`（最多等 10 分钟），
//!   不进日志、不回前端、不进模型上下文；
//! - 可见终端：新开控制台跑 CLI 自己的登录命令（不叠加 `run_env`），等用户关窗口（最多 30 分钟）；
//!   设备码类条目的首次初始化（`step=setup`）也走这条路；
//! - 两种方式开始时都记 `logging_in`，结束（成功、失败、超时、本人取消）后重新查一次状态，变化即广播
//!   `cli_auth_changed`；同一条目同时只允许一个登录流程；
//! - 返回值带宿主最多等多久（`expiresInSecs`）；本人可以提前结束等待（[`login_cancel`]，P8 H6）；
//! - 远程 MCP 条目不经这里：TODO(2025-11-26, P2b)：前端改调通用 MCP OAuth 连接命令（见
//!   `src/features/abilities/cli/catalog/remoteMcpLogin.ts` 的占位）；
//! - 图形版命令与终端桥都经 [`service`]（方案 C O1）：桥上发起的登录结束时经 [`Finished`] 报了结。

pub mod service;

use super::super::codes::{
    CliError, CliResult, LOCAL_CLI_CATALOG_LOGIN_FAILED, LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED,
};
use super::super::detect;
use super::super::events;
use super::auth;
use super::constants::{
    DEVICE_LOGIN_POLL_TIMEOUT_SECS, DEVICE_LOGIN_START_TIMEOUT_SECS, TERMINAL_LOGIN_WAIT,
    VERIFICATION_URL_SCHEME,
};
use super::exec;
use super::login_cancel;
use super::types::{
    CatalogItem, CliAuthState, CliCatalogEntry, CliLoginStarted, CliLoginStep, LoginSpec,
};
use super::visible_terminal;
use crate::host::oauth_flow::{FlowFailure, FlowOutcome};
use std::path::{Path, PathBuf};

/// 登录等待结束、重新查过状态后调一次（终端桥发起的登录用）：已登录为成功，否则失败。
pub type Finished = Box<dyn FnOnce(FlowOutcome) + Send>;

fn login_failed(message: impl Into<String>) -> CliError {
    CliError::coded(LOCAL_CLI_CATALOG_LOGIN_FAILED, message)
}

/// 设备码第一步的输出 → (授权链接, 设备码)（纯函数）。错误消息不带输出原文（里面有设备码）。
pub fn parse_device_start(
    exit_code: i32,
    stdout: &str,
    url_pointer: &str,
    code_pointer: &str,
) -> CliResult<(String, String)> {
    if exit_code != 0 {
        return Err(login_failed(format!(
            "login start exited with code {exit_code}"
        )));
    }
    let json: serde_json::Value = serde_json::from_str(stdout.trim())
        .map_err(|_| login_failed("login start did not print JSON"))?;
    let text = |pointer: &str| {
        json.pointer(pointer)
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    let url = text(url_pointer).filter(|url| url.starts_with(VERIFICATION_URL_SCHEME));
    let Some(url) = url else {
        return Err(login_failed(
            "login start did not return an https verification url",
        ));
    };
    let Some(code) = text(code_pointer) else {
        return Err(login_failed("login start did not return a device code"));
    };
    Ok((url, code))
}

/// 登录结束：放开占位、重新查一次状态（变化即广播），有人等结果时报了结。
async fn finish(user_root: &Path, catalog_id: &str, on_finish: Option<Finished>) {
    auth::end_login(catalog_id);
    let outcome = match auth::refresh(user_root, catalog_id).await {
        Ok(status) if status.state == CliAuthState::LoggedIn => Ok(()),
        Ok(_) => Err(FlowFailure::new(LOCAL_CLI_CATALOG_LOGIN_FAILED)),
        Err(error) => {
            tracing::warn!(catalog_id, %error, "refresh cli auth status after login failed");
            let code = error.code.unwrap_or(LOCAL_CLI_CATALOG_LOGIN_FAILED);
            Err(FlowFailure::new(code))
        }
    };
    if let Some(on_finish) = on_finish {
        on_finish(outcome);
    }
}

fn mark_logging_in(catalog_id: &str) {
    auth::record(
        auth::status(catalog_id, CliAuthState::LoggingIn, None),
        events::auth_changed,
    );
}

struct Run {
    user_root: PathBuf,
    entry: &'static CliCatalogEntry,
    program: PathBuf,
    path_env: Option<String>,
    on_finish: Option<Finished>,
}

fn terminal(run: Run, argv: &'static [String]) -> CliResult<CliLoginStarted> {
    let mut child = visible_terminal::spawn(&run.program, argv, run.entry, run.path_env.as_deref())
        .map_err(|error| login_failed(format!("open the login window: {error}")))?;
    mark_logging_in(&run.entry.id);
    let cancelled = login_cancel::arm(&run.entry.id);
    crate::runtime::spawn_background(async move {
        tokio::select! {
            waited = tokio::time::timeout(TERMINAL_LOGIN_WAIT, child.wait()) => {
                if waited.is_err() {
                    tracing::info!(catalog_id = %run.entry.id, "stopped waiting for the login window");
                }
            }
            () = cancelled.notified() => {
                tracing::info!(catalog_id = %run.entry.id, "login window wait cancelled");
            }
        }
        login_cancel::disarm(&run.entry.id);
        finish(&run.user_root, &run.entry.id, run.on_finish).await;
    });
    Ok(CliLoginStarted::Terminal {
        expires_in_secs: u32::try_from(TERMINAL_LOGIN_WAIT.as_secs()).ok(),
    })
}

async fn device(
    run: Run,
    start: &'static [String],
    poll: &'static [String],
    (url_pointer, code_pointer): (&str, &str),
) -> CliResult<CliLoginStarted> {
    let path_env = run.path_env.as_deref();
    let cmd = exec::command(&run.program, start, run.entry, path_env);
    let out = exec::run(cmd, DEVICE_LOGIN_START_TIMEOUT_SECS)
        .await
        .map_err(|failure| login_failed(format!("login start failed: {}", failure.0)))?;
    let (verification_url, device_code) =
        parse_device_start(out.exit_code, &out.stdout, url_pointer, code_pointer)?;
    mark_logging_in(&run.entry.id);
    let cancelled = login_cancel::arm(&run.entry.id);
    crate::runtime::spawn_background(async move {
        let args = exec::poll_args(poll, &device_code);
        let cmd = exec::command(&run.program, &args, run.entry, run.path_env.as_deref());
        tokio::select! {
            polled = exec::run(cmd, DEVICE_LOGIN_POLL_TIMEOUT_SECS) => {
                if let Err(failure) = polled {
                    tracing::info!(catalog_id = %run.entry.id, error = %failure.0, "device login poll ended");
                }
            }
            () = cancelled.notified() => {
                tracing::info!(catalog_id = %run.entry.id, "device login poll cancelled");
            }
        }
        login_cancel::disarm(&run.entry.id);
        finish(&run.user_root, &run.entry.id, run.on_finish).await;
    });
    Ok(CliLoginStarted::DeviceCode {
        verification_url,
        expires_in_secs: u32::try_from(DEVICE_LOGIN_POLL_TIMEOUT_SECS).ok(),
    })
}

async fn dispatch(run: Run, step: CliLoginStep) -> CliResult<CliLoginStarted> {
    let entry = run.entry;
    match (&entry.login, step) {
        (LoginSpec::Terminal { argv }, CliLoginStep::Login) => terminal(run, argv),
        (
            LoginSpec::DeviceCode {
                setup: Some(setup), ..
            },
            CliLoginStep::Setup,
        ) => terminal(run, setup),
        (
            LoginSpec::DeviceCode {
                start,
                poll,
                verification_url_pointer,
                device_code_pointer,
                ..
            },
            CliLoginStep::Login,
        ) => {
            let pointers = (
                verification_url_pointer.as_str(),
                device_code_pointer.as_str(),
            );
            device(run, start, poll, pointers).await
        }
        (_, CliLoginStep::Setup) => Err(login_failed(format!(
            "catalog entry `{}` has no setup step",
            entry.id
        ))),
    }
}

/// 目录条目与本机可执行路径（远程 MCP、未安装、版本不受支持时报错）。
fn resolve(user_root: &Path, catalog_id: &str) -> CliResult<(&'static CliCatalogEntry, PathBuf)> {
    let entry: &'static CliCatalogEntry = match super::find(catalog_id)? {
        CatalogItem::Cli(entry) => entry,
        CatalogItem::RemoteMcp(_) => {
            return Err(login_failed(format!(
                "catalog entry `{catalog_id}` is a remote MCP connection; sign in through MCP OAuth"
            )));
        }
    };
    let program = match auth::ready(user_root, entry)? {
        Ok(program) => program,
        Err(CliAuthState::UnsupportedVersion) => {
            return Err(CliError::coded(
                LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED,
                format!(
                    "`{}` is outside the supported range {}",
                    entry.bin, entry.supported
                ),
            ));
        }
        Err(_) => return Err(CliError::not_found(&entry.bin)),
    };
    Ok((entry, program))
}

// 图形版命令（经 `service::login`）专用；终端桥走 `service::start` → `start_with`。
#[cfg(feature = "gui")]
pub async fn start(
    user_root: &Path,
    catalog_id: &str,
    step: CliLoginStep,
) -> CliResult<CliLoginStarted> {
    start_with(user_root, catalog_id, step, None).await
}

/// 同 [`start`]；`on_finish` 在登录等待结束、重新查过状态后调用（起不来时不调）。
async fn start_with(
    user_root: &Path,
    catalog_id: &str,
    step: CliLoginStep,
    on_finish: Option<Finished>,
) -> CliResult<CliLoginStarted> {
    let (entry, program) = resolve(user_root, catalog_id)?;
    if !auth::begin_login(catalog_id) {
        return Err(login_failed(format!(
            "a login for `{catalog_id}` is already in progress"
        )));
    }
    let run = Run {
        user_root: user_root.to_path_buf(),
        entry,
        program,
        path_env: detect::search_path(user_root),
        on_finish,
    };
    let result = dispatch(run, step).await;
    if result.is_err() {
        auth::end_login(catalog_id);
    }
    result
}
