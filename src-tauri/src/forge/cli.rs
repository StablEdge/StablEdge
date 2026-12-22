//! 读本机命令行工具（gh / glab）登录时共用的部分：交给它们的主机参数、子进程运行与输出。
//!
//! - 只在用户点了导入，或账号选了「跟随 GitHub CLI 登录」时才会起子进程；
//! - 程序名与参数都是固定的白名单，唯一来自用户的是主机，先经 [`CliHost`] 规范化；
//! - 子进程禁止交互、不弹窗口、带超时，超时即结束；
//! - 输出里有令牌：只在本域内存里用，不进日志、错误消息与返回值。

use std::io::ErrorKind;
use std::process::Stdio;

use super::accounts::normalize_host;
use super::codes;
use super::constants as c;
use super::types::{ForgeError, ForgeResult};

/// 交给命令行工具的主机参数：已规范成 `host[:port]`，并且不会被当成选项。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliHost(String);

impl CliHost {
    /// 规则同添加账号时的主机（[`normalize_host`]）；另外不许以 `-` 开头。
    pub fn parse(raw: &str, allow_insecure_http: bool) -> ForgeResult<Self> {
        let host = normalize_host(raw, allow_insecure_http)?;
        if host.starts_with(c::OPTION_PREFIX) {
            return Err(ForgeError::new(
                codes::INVALID_INPUT,
                "主机地址不合法".into(),
            ));
        }
        Ok(Self(host))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// 子进程的输出。
pub struct CliOutput {
    pub success: bool,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl CliOutput {
    /// stderr 里有没有这段话（`needle` 用小写；只用于分类，原文不外传）。
    pub fn stderr_contains(&self, needle: &str) -> bool {
        String::from_utf8_lossy(&self.stderr)
            .to_ascii_lowercase()
            .contains(needle)
    }

    /// 版本过旧：报「不认识的参数」。
    pub fn unknown_flag(&self) -> bool {
        !self.success && self.stderr_contains(c::CLI_UNKNOWN_FLAG_MARKER)
    }

    /// stdout 的第一行（去掉首尾空白）；什么都没打印时是空串。
    pub fn first_line(&self) -> String {
        String::from_utf8_lossy(&self.stdout)
            .lines()
            .next()
            .unwrap_or_default()
            .trim()
            .to_string()
    }
}

/// 子进程没跑起来或没跑完。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CliRunError {
    NotFound,
    Timeout,
    Io,
}

/// 运行一次命令行工具：`cleared_env` 是要从子进程里清掉的环境变量，`extra_env` 是要加上的。
pub async fn run(
    program: &str,
    args: &[&str],
    cleared_env: &[&str],
    extra_env: &[(&str, &str)],
) -> Result<CliOutput, CliRunError> {
    #[cfg(not(target_os = "macos"))]
    let mut cmd = tokio::process::Command::new(program);
    // macOS：从访达 / 程序坞启动时进程 PATH 只有系统目录，按合并了登录 shell PATH 的搜索路径
    // 找到 gh / glab 的绝对路径来启动，子进程也拿这份 PATH（保护清单 §55）。
    #[cfg(target_os = "macos")]
    let mut cmd = crate::macos_login_path::tokio_command(program).await;
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for name in cleared_env {
        cmd.env_remove(name);
    }
    for (name, value) in extra_env {
        cmd.env(name, value);
    }
    crate::process::no_window::apply_tokio(&mut cmd);
    let child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) if e.kind() == ErrorKind::NotFound => return Err(CliRunError::NotFound),
        Err(_) => return Err(CliRunError::Io),
    };
    match tokio::time::timeout(c::CLI_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(out)) => Ok(CliOutput {
            success: out.status.success(),
            stdout: out.stdout,
            stderr: out.stderr,
        }),
        Ok(Err(_)) => Err(CliRunError::Io),
        // 超时：future 被丢弃，kill_on_drop 结束子进程。
        Err(_) => Err(CliRunError::Timeout),
    }
}
