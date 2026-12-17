//! CLI 目录登录的服务层（方案 C O1，对齐稿 v2 §9.5）：图形版命令与终端桥都调这里。
//!
//! - [`login`]：图形版 `cli_catalog_login`（设备码类返回授权链接，终端类开可见终端窗口）；
//! - [`start`]：终端 `cli.login.start`。设备码类与图形版一样在后台轮询，了结经 `done` 报出
//!   （重新查过状态后已登录为成功，否则 `LOCAL_CLI_CATALOG_LOGIN_FAILED`）；终端类**不由宿主代跑**，
//!   只给出要在用户终端里跑的命令（[`RunYourself`]，带上环境规则，客户端可以前台代跑，C10），
//!   跑完由客户端调 [`recheck`] 重新查状态；
//! - [`cancel`]：按 flow_id 结束宿主侧的等待（同图形版取消）；[`cancel_entry`]：图形版按条目取消；
//! - [`status`]：查一次登录状态。
//!
//! 命令只从目录条目生成（[`terminal_command`]）：program 是本机找到的路径，args 是目录里的 argv，
//! 桥不收客户端传来的参数。
//!
//! 设备码只在宿主内存里，不进 [`FlowStarted`]、不进日志。

use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use super::super::constants::DEVICE_LOGIN_POLL_TIMEOUT_SECS;
use super::super::exec::{terminal_env, TerminalEnv};
use super::super::types::{
    CatalogItem, CliAuthStatus, CliCatalogEntry, CliLoginStarted, CliLoginStep, LoginSpec,
};
use super::super::{auth, login_cancel};
use super::{login_failed, Finished};
use crate::cli::codes::CliResult;
use crate::cli::detect::search_path;
use crate::cli::types::CliCatalogChangedPayload;
use crate::host::oauth_flow::{expires_at_ms, flow_channel, random_flow_id, FlowStarted};

#[path = "service_quote.rs"]
mod quote;
pub use quote::command_line;

/// 终端发起、还在等的设备码登录：flow_id → 目录条目 id（每个条目同时只有一个登录）。
static FLOWS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Mutex::default);

fn flows() -> MutexGuard<'static, HashMap<String, String>> {
    FLOWS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 终端类登录：在用户终端里跑的命令（宿主不执行）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunYourself {
    pub program: String,
    pub args: Vec<String>,
    /// 按本平台 shell 规则转义好的整行，只用来显示（[`command_line`]）。
    pub command_line: String,
    /// 前台代跑时的环境（同图形版可见终端，[`terminal_env`]）。
    pub env: TerminalEnv,
}

/// [`recheck`] 的结果。
#[derive(Debug)]
pub enum Recheck {
    /// 重新查过的状态（已广播）。
    Status(CliAuthStatus),
    /// 条目在目录里但不是 CLI 登录类（远程 MCP 条目走 MCP OAuth）。
    NotTerminal,
}

/// 终端发起的结果。
#[derive(Debug)]
pub enum CliFlowStarted {
    Device(FlowStarted),
    RunYourself(RunYourself),
}

/// 图形版发起（`step=setup` 为首次初始化）。
#[cfg(feature = "gui")]
pub async fn login(
    user_root: &Path,
    catalog_id: &str,
    step: CliLoginStep,
) -> CliResult<CliLoginStarted> {
    super::start(user_root, catalog_id, step).await
}

/// 终端发起：设备码类开始后台轮询，终端类只给出命令。
pub async fn start(user_root: &Path, catalog_id: &str) -> CliResult<CliFlowStarted> {
    let (entry, program) = super::resolve(user_root, catalog_id)?;
    if let LoginSpec::DeviceCode { .. } = &entry.login {
        return device(user_root, catalog_id)
            .await
            .map(CliFlowStarted::Device);
    }
    let path_env = search_path(user_root);
    terminal_command(entry, &program, CliLoginStep::Login, path_env.as_deref())
        .map(CliFlowStarted::RunYourself)
        .ok_or_else(|| login_failed("terminal entry has no login command"))
}

/// 终端发起首次初始化（`cli.login.start` 的 `step=setup`，D3）：和终端类登录同一口径，**不由宿主
/// 代跑**，只给出目录里 `setup` 那组参数；条目没有初始化步骤返回 `None`（桥回
/// `TUI_BRIDGE_CLI_SETUP_UNAVAILABLE`）。跑完后客户端再不带 step 调一次 [`start`] 走登录。
pub fn setup(user_root: &Path, catalog_id: &str) -> CliResult<Option<RunYourself>> {
    let (entry, program) = super::resolve(user_root, catalog_id)?;
    let path_env = search_path(user_root);
    Ok(terminal_command(
        entry,
        &program,
        CliLoginStep::Setup,
        path_env.as_deref(),
    ))
}

/// 在用户终端里跑的那条命令（登录或初始化），只从目录条目生成：`program` 是本机找到的路径，
/// args 是目录里那一步的 argv，环境规则同可见终端。这一步不在终端里跑（设备码登录、没有初始化）时 `None`。
fn terminal_command(
    entry: &CliCatalogEntry,
    program: &Path,
    step: CliLoginStep,
    path_env: Option<&str>,
) -> Option<RunYourself> {
    let argv = match (step, &entry.login) {
        (CliLoginStep::Login, LoginSpec::Terminal { argv }) => argv.as_slice(),
        (CliLoginStep::Login, LoginSpec::DeviceCode { .. }) => return None,
        (CliLoginStep::Setup, login) => setup_argv(login)?,
    };
    Some(run_yourself(program, argv, terminal_env(entry, path_env)))
}

/// 跑完登录命令后重新查一次（桥 `cli.login.recheck`，C10）：同 [`status`]（状态变化照常广播
/// `cli_auth_changed`），查完再经 `notify` 发一次登记表刷新信号（命令层传
/// `cli::events::catalog_changed`，测试传记录器），图形版和别的连接跟着刷新。
/// 条目不在目录里照旧回 `LOCAL_CLI_CATALOG_NOT_FOUND`。
pub async fn recheck(
    user_root: &Path,
    catalog_id: &str,
    notify: &(dyn Fn(CliCatalogChangedPayload) + Sync),
) -> CliResult<Recheck> {
    let entry = match super::super::find(catalog_id)? {
        CatalogItem::Cli(entry) => entry,
        CatalogItem::RemoteMcp(_) => return Ok(Recheck::NotTerminal),
    };
    let status = status(user_root, catalog_id).await?;
    notify(crate::cli::events::payload(&entry.bin, 0, 0, 0));
    Ok(Recheck::Status(status))
}

/// 这个目录条目有没有初始化步骤（管理面板标 `setup`；不看本机装没装）。
pub fn has_setup(catalog_id: &str) -> bool {
    super::super::find_cli(catalog_id).is_ok_and(|entry| setup_argv(&entry.login).is_some())
}

/// 目录条目的初始化参数：只有设备码类条目可能带（终端类登录本身就在用户的终端里跑）。
fn setup_argv(login: &LoginSpec) -> Option<&[String]> {
    match login {
        LoginSpec::DeviceCode {
            setup: Some(setup), ..
        } => Some(setup.as_slice()),
        _ => None,
    }
}

/// 在用户终端里跑的一条命令（登录与初始化共用）。
fn run_yourself(program: &Path, argv: &[String], env: TerminalEnv) -> RunYourself {
    let program = program.to_string_lossy().into_owned();
    let command_line = command_line(&program, argv, cfg!(windows));
    RunYourself {
        program,
        args: argv.to_vec(),
        command_line,
        env,
    }
}

async fn device(user_root: &Path, catalog_id: &str) -> CliResult<FlowStarted> {
    let flow_id = random_flow_id();
    let (notifier, done) = flow_channel();
    flows().insert(flow_id.clone(), catalog_id.to_owned());
    let finished_id = flow_id.clone();
    let on_finish: Finished = Box::new(move |outcome| {
        flows().remove(&finished_id);
        notifier.notify(outcome);
    });
    let started =
        super::start_with(user_root, catalog_id, CliLoginStep::Login, Some(on_finish)).await;
    let (verification_url, expires_in_secs) = match started {
        Ok(CliLoginStarted::DeviceCode {
            verification_url,
            expires_in_secs,
        }) => (verification_url, expires_in_secs),
        Ok(CliLoginStarted::Terminal { .. }) => {
            flows().remove(&flow_id);
            return Err(login_failed("device code entry opened a login window"));
        }
        Err(error) => {
            flows().remove(&flow_id);
            return Err(error);
        }
    };
    let wait = expires_in_secs.map_or(DEVICE_LOGIN_POLL_TIMEOUT_SECS, u64::from);
    Ok(FlowStarted {
        flow_id,
        url: verification_url,
        redirect_uri: None,
        user_code: None,
        expires_at_ms: expires_at_ms(Duration::from_secs(wait)),
        interval_secs: None,
        browser_opened: false,
        manual_paste: false,
        done,
    })
}

/// 终端取消：结束这次登录的等待（之后照常重新查状态并广播）；不存在或已结束返回 `false`。
pub fn cancel(flow_id: &str) -> bool {
    let Some(catalog_id) = flows().remove(flow_id) else {
        return false;
    };
    login_cancel::cancel(&catalog_id)
}

/// 图形版取消：按条目结束等待；条目不存在时报错，没有在等的登录时什么都不做。
#[cfg(feature = "gui")]
pub fn cancel_entry(catalog_id: &str) -> CliResult<()> {
    super::super::find(catalog_id)?;
    login_cancel::cancel(catalog_id);
    Ok(())
}

/// 查一次登录状态（登录进行中直接返回 `logging_in`）。
pub async fn status(user_root: &Path, catalog_id: &str) -> CliResult<CliAuthStatus> {
    auth::refresh(user_root, catalog_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_ends_the_wait_of_the_flow_once() {
        let catalog_id = "cli-login-service-test";
        let _signal = login_cancel::arm(catalog_id);
        flows().insert("flow-test".to_owned(), catalog_id.to_owned());
        assert!(cancel("flow-test"));
        assert!(!cancel("flow-test"), "取消一次后就没有了");
        assert!(!cancel("flow-unknown"));
    }
}

#[cfg(test)]
#[path = "service_setup_tests.rs"]
mod setup_tests;

#[cfg(test)]
#[path = "service_run_tests.rs"]
mod run_tests;
