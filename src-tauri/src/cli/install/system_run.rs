//! 系统包管理器来源的专用执行器：经提权程序以管理员身份执行系统安装器。
//!
//! 不走 [`crate::security::exec::run_oneshot`]：那边到点就结束整棵进程树，而系统安装器装到一半被结束会
//! 损坏系统的软件包数据库。这里的规则：
//!
//! - 安装器的输出写进一个临时文件，不接管道。我们不再等它、甚至应用退出之后，安装器照样能写，不会因为
//!   对端关闭而中断；返回时只读文件末尾 [`CLI_INSTALL_OUTPUT_MAX_BYTES`] 字节（标准输出和标准错误合在一起）。
//! - 等授权有上限：到点安装器一个字都没输出、提权程序也还结束得了，就是还停在密码框，结束提权程序
//!   （密码框随之关闭），返回 [`RunError::NotAuthorized`]。
//! - 安装器已经有输出，或者提权程序结束不了（它已经是管理员身份的进程），说明在装了：不动它，接着等到
//!   安装上限；到点还没完就返回 [`RunError::StillRunning`]，进程留着继续跑。
//! - 等待中途被丢弃（对话被中断、sidecar 断开）按同一条规则处理：还停在密码框就关掉，已经在装就不动。
//!
//! 时限和「结束提权程序」的动作都可注入，单测用普通的 shell 命令把每条路径跑到。

use super::constants::{CLI_INSTALL_OUTPUT_MAX_BYTES, CLI_INSTALL_WORKDIR_PREFIX};
use super::effects::{RunError, RunOutput};
use super::system_pkg::{
    SYSTEM_AUTH_TIMEOUT_SECS, SYSTEM_INSTALL_TIMEOUT_SECS, SYSTEM_INSTALL_WORKDIR,
};
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::time::{Duration, Instant};
use tokio::process::{Child, Command};
use tokio::time::timeout;

/// 退出码拿不到（被信号结束）时的取值。
const UNKNOWN_EXIT_CODE: i32 = -1;

/// 两个时限，都从发起算起。
#[derive(Debug, Clone, Copy)]
pub(super) struct Limits {
    pub(super) auth: Duration,
    pub(super) install: Duration,
}

impl Limits {
    const SYSTEM: Self = Self {
        auth: Duration::from_secs(SYSTEM_AUTH_TIMEOUT_SECS),
        install: Duration::from_secs(SYSTEM_INSTALL_TIMEOUT_SECS),
    };
}

enum Waited {
    Exited(ExitStatus),
    NotAuthorized,
    StillRunning,
}

fn failed_to(action: &str, error: &std::io::Error) -> RunError {
    RunError::Spawn(format!("{action}: {error}"))
}

/// 标准输出和标准错误各一个写入端，追加写进同一个文件。
fn log_writers(path: &Path) -> std::io::Result<(Stdio, Stdio)> {
    let out = OpenOptions::new().append(true).open(path)?;
    let err = out.try_clone()?;
    Ok((out.into(), err.into()))
}

/// 安装器是不是一个字都还没输出；看不了文件时按「有输出」算（宁可不结束进程）。
fn is_silent(log: &Path) -> bool {
    std::fs::metadata(log).is_ok_and(|meta| meta.len() == 0)
}

/// 文件末尾最多 `max` 字节（另开一个读取端，不动写入端的位置）。
fn read_tail(log: &Path, max: usize) -> String {
    let max = u64::try_from(max).unwrap_or(u64::MAX);
    let mut bytes = Vec::new();
    if let Ok(mut file) = File::open(log) {
        let len = file.metadata().map(|meta| meta.len()).unwrap_or_default();
        if file.seek(SeekFrom::Start(len.saturating_sub(max))).is_ok() {
            let _ = file.take(max).read_to_end(&mut bytes);
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// 正在跑的提权程序。还没有结论就被丢弃时，按「还停在密码框才结束」处理。
struct Running<F: Fn(&mut Child) -> std::io::Result<()>> {
    child: Child,
    log: PathBuf,
    stop: F,
    /// 已经有结论（退出了，或决定留着它继续跑）：丢弃时不再碰进程。
    settled: bool,
}

impl<F: Fn(&mut Child) -> std::io::Result<()>> Running<F> {
    /// 还停在授权这一步就结束提权程序；返回是否结束了它。
    fn stop_if_unauthorized(&mut self) -> bool {
        is_silent(&self.log) && (self.stop)(&mut self.child).is_ok()
    }

    async fn exit(&mut self) -> Result<ExitStatus, RunError> {
        let status = self.child.wait().await;
        status.map_err(|error| failed_to("wait for the installer", &error))
    }

    async fn wait(&mut self, limits: Limits) -> Result<Waited, RunError> {
        let started = Instant::now();
        if let Ok(status) = timeout(limits.auth, self.exit()).await {
            return status.map(Waited::Exited);
        }
        if self.stop_if_unauthorized() {
            // 结束动作和进程自己退出可能撞在一起：有退出码就是它自己退出的，照常处理。
            let status = self.exit().await?;
            return Ok(match status.code() {
                Some(_) => Waited::Exited(status),
                None => Waited::NotAuthorized,
            });
        }
        let rest = limits.install.saturating_sub(started.elapsed());
        match timeout(rest, self.exit()).await {
            Ok(status) => status.map(Waited::Exited),
            Err(_) => Ok(Waited::StillRunning),
        }
    }
}

impl<F: Fn(&mut Child) -> std::io::Result<()>> Drop for Running<F> {
    fn drop(&mut self) {
        if !self.settled {
            let _ = self.stop_if_unauthorized();
        }
    }
}

/// 执行已经构造好的命令（程序、参数、工作目录由调用方定）。`stop` 是「结束提权程序」的动作。
pub(super) async fn run_with<F>(
    mut cmd: Command,
    limits: Limits,
    stop: F,
) -> Result<RunOutput, RunError>
where
    F: Fn(&mut Child) -> std::io::Result<()>,
{
    let log = tempfile::Builder::new()
        .prefix(CLI_INSTALL_WORKDIR_PREFIX)
        .tempfile()
        .map_err(|error| failed_to("create the installer log", &error))?;
    let (out, err) =
        log_writers(log.path()).map_err(|error| failed_to("open the installer log", &error))?;
    cmd.stdin(Stdio::null()).stdout(out).stderr(err);
    let child = cmd
        .spawn()
        .map_err(|error| RunError::Spawn(error.to_string()))?;
    let mut running = Running {
        child,
        log: log.path().to_path_buf(),
        stop,
        settled: false,
    };
    let waited = running.wait(limits).await;
    running.settled = true;
    // 临时文件随本函数返回删除；安装器还在跑时，它手里的写入端照样可用。
    let output = read_tail(log.path(), CLI_INSTALL_OUTPUT_MAX_BYTES);
    match waited? {
        Waited::Exited(status) => Ok(RunOutput {
            exit_code: status.code().unwrap_or(UNKNOWN_EXIT_CODE),
            stdout: output,
            stderr: String::new(),
        }),
        Waited::NotAuthorized => Err(RunError::NotAuthorized(limits.auth.as_secs())),
        Waited::StillRunning => Err(RunError::StillRunning(limits.install.as_secs())),
    }
}

/// 以管理员身份执行系统安装器：`program` 是提权程序，`args` 是安装器绝对路径和它的参数。
pub async fn run(program: &Path, args: &[String]) -> Result<RunOutput, RunError> {
    let mut cmd = crate::process::no_window::tokio_command(program);
    cmd.args(args).current_dir(SYSTEM_INSTALL_WORKDIR);
    run_with(cmd, Limits::SYSTEM, Child::start_kill).await
}

#[cfg(all(test, unix))]
#[path = "system_run_tests.rs"]
mod tests;
