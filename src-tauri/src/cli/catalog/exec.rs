//! 后台执行目录 CLI 的只读状态命令与设备码登录命令：不经 shell、stdin 置空、无窗口、超时回收，
//! 统一走 [`run_oneshot`]。
//!
//! 环境：去掉条目 `clear_env` 里的变量（令牌类变量一律不注入，凭据只用 CLI 自己存的）、叠加
//! `run_env`（关更新 / Skills 提示等），PATH 换成宿主搜索路径（找得到内置 node）。工作目录固定为系统
//! 临时目录：不继承宿主 cwd，`glab` 这类会读当前 git 仓库远端的 CLI 不会被宿主目录带偏。

use super::constants::{AUTH_OUTPUT_MAX_BYTES, DEVICE_CODE_PLACEHOLDER};
use super::types::CliCatalogEntry;
use crate::mcp::constants_launch::ENV_PATH;
use crate::security::exec::{run_oneshot, OneshotError, OneshotOutput};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;

/// 执行失败（起不来、等待出错、超时）；消息里不含参数（设备码在参数里）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecFailure(pub String);

/// 交互登录命令的环境（可见终端、终端前台跑共用，C10）：去掉哪些变量、设哪些变量、在哪个目录跑。
/// 不含 `run_env`（那组变量会关掉登录需要的交互提示）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalEnv {
    /// 条目的 `clear_env`。
    pub remove: Vec<String>,
    /// 只有 PATH 一个键（宿主搜索路径；拿不到时为空）。
    pub set: BTreeMap<String, String>,
    /// 系统临时目录。
    pub cwd: PathBuf,
}

/// 条目的交互环境规则（纯函数）：[`apply_env`] 与终端桥 `cli.login.start` 的 `exec` 都从这里取，
/// 两边不各写一份。
pub fn terminal_env(entry: &CliCatalogEntry, path_env: Option<&str>) -> TerminalEnv {
    TerminalEnv {
        remove: entry.clear_env.clone(),
        set: path_env
            .map(|path| (ENV_PATH.to_owned(), path.to_owned()))
            .into_iter()
            .collect(),
        cwd: std::env::temp_dir(),
    }
}

/// 给子进程套上条目的环境规则；`with_run_env=false` 用于可见终端登录（不关交互提示）。
/// 顺序：去掉 `clear_env` → 叠加 `run_env` → 设 PATH → 定工作目录。
pub fn apply_env(
    cmd: &mut tokio::process::Command,
    entry: &CliCatalogEntry,
    path_env: Option<&str>,
    with_run_env: bool,
) {
    let env = terminal_env(entry, path_env);
    for name in &env.remove {
        cmd.env_remove(name);
    }
    if with_run_env {
        cmd.envs(&entry.run_env);
    }
    cmd.envs(&env.set);
    cmd.current_dir(&env.cwd);
}

/// 后台命令：args、stdin 置空、环境规则（叠加 `run_env`）。
pub fn command(
    program: &Path,
    args: &[String],
    entry: &CliCatalogEntry,
    path_env: Option<&str>,
) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args).stdin(Stdio::null());
    apply_env(&mut cmd, entry, path_env, true);
    cmd
}

/// 设备码登录第二步的参数：把占位符换成设备码。
pub fn poll_args(poll: &[String], device_code: &str) -> Vec<String> {
    poll.iter()
        .map(|arg| arg.replace(DEVICE_CODE_PLACEHOLDER, device_code))
        .collect()
}

pub async fn run(
    cmd: tokio::process::Command,
    timeout_secs: u64,
) -> Result<OneshotOutput, ExecFailure> {
    match run_oneshot(cmd, timeout_secs, AUTH_OUTPUT_MAX_BYTES).await {
        Ok(out) => Ok(out),
        Err(OneshotError::Timeout(timeout)) => {
            Err(ExecFailure(format!("timed out after {}s", timeout.secs)))
        }
        Err(OneshotError::Spawn(message) | OneshotError::Wait(message)) => {
            Err(ExecFailure(message))
        }
    }
}

#[cfg(test)]
#[path = "exec_tests.rs"]
mod tests;
