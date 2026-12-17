//! 共享的 git 子进程执行器（`git_status` 只读链与 `git_ops` 写链复用）。
//!
//! 固定参数白名单由调用方传入（不接受外部任意 git 参数），`current_dir` 为已
//! 校验的目录，带超时与 `kill_on_drop`，stderr 截断脱敏（E2/SEC6）。git 可执行
//! 由 [`crate::git_bin`] 解析（系统优先、便携兜底）。
//!
//! 中性运行器（[`run_git_envs`] / [`GitOutput`] / [`GitRunError`] / [`stderr_preview`]）
//! 为 `pub(crate)`，供同为 git 域的 [`crate::git_ops`] 复用，避免重复 spawn 封装；
//! 错误码映射（[`exec_failed`] / [`run_error`]）保留 `git_status` 私有语义。

use std::io::ErrorKind;
use std::path::Path;
use std::process::Stdio;

use tokio::process::Command;
use tokio::time::timeout;

use super::error::GitStatusError;
use super::{codes, constants};

/// 本地只读 git 命令的默认超时（写链读配置等短查询复用）。
pub(crate) const DEFAULT_TIMEOUT: std::time::Duration = constants::COMMAND_TIMEOUT;

/// git 子进程的统一结果。
pub(crate) struct GitOutput {
    pub exit_code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

/// 运行 git 时的失败原因（内部用，未映射到错误码前）。
pub(crate) enum GitRunError {
    /// git 可执行不在 PATH 且无便携兜底。
    NotFound,
    /// spawn / 等待子进程时的 IO 异常。
    Io(String),
    /// 超时。
    Timeout,
}

/// 以固定参数运行 git，`cwd` 为工作目录；不需要环境变量时传 `&[]`。可额外注入环境变量（如 `GIT_INDEX_FILE` 用隔离的临时暂存区做
/// 底层 commit-tree 拼装，避免触碰用户工作树 / 真实 index）。
pub(crate) async fn run_git_envs(
    args: &[&str],
    cwd: &Path,
    envs: &[(&str, &str)],
) -> Result<GitOutput, GitRunError> {
    run_git_with_timeout(args, cwd, envs, constants::COMMAND_TIMEOUT).await
}

/// 同 [`run_git_envs`]，由调用方给超时：检出整棵工作树、提交大批改动远超状态查询的时长。
pub(crate) async fn run_git_with_timeout(
    args: &[&str],
    cwd: &Path,
    envs: &[(&str, &str)],
    limit: std::time::Duration,
) -> Result<GitOutput, GitRunError> {
    let mut cmd = Command::new(crate::git_bin::git_bin());
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (k, v) in envs {
        cmd.env(k, v);
    }

    crate::process::no_window::apply_tokio(&mut cmd);

    let child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) if e.kind() == ErrorKind::NotFound => return Err(GitRunError::NotFound),
        Err(e) => return Err(GitRunError::Io(e.to_string())),
    };

    match timeout(limit, child.wait_with_output()).await {
        Ok(Ok(out)) => Ok(GitOutput {
            exit_code: out.status.code(),
            stdout: out.stdout,
            stderr: out.stderr,
        }),
        Ok(Err(e)) => Err(GitRunError::Io(e.to_string())),
        // 超时：future 被丢弃，kill_on_drop 终止子进程。
        Err(_) => Err(GitRunError::Timeout),
    }
}

/// 把 stderr 截断为定长预览，避免大段内容回流（E2/SEC6）。
pub(crate) fn stderr_preview(stderr: &[u8]) -> String {
    let take = stderr.len().min(constants::MAX_STDERR_PREVIEW_BYTES);
    String::from_utf8_lossy(&stderr[..take]).trim().to_string()
}

pub(super) fn exec_failed(op: &str, output: &GitOutput) -> GitStatusError {
    GitStatusError::new(
        codes::EXEC_FAILED,
        format!(
            "git {op} 退出码 {:?}: {}",
            output.exit_code,
            stderr_preview(&output.stderr)
        ),
    )
}

/// 把 [`GitRunError`] 映射为对外错误码；`NotFound` 返回 `None`，由调用方决定
/// 降级策略（git 不存在 → 不可用）。
pub(super) fn run_error(op: &str, e: GitRunError) -> Option<GitStatusError> {
    match e {
        GitRunError::NotFound => None,
        GitRunError::Io(msg) => Some(GitStatusError::new(
            codes::EXEC_FAILED,
            format!("git {op} 执行失败: {msg}"),
        )),
        GitRunError::Timeout => Some(GitStatusError::retryable(
            codes::TIMEOUT,
            format!("git {op} 超时"),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stderr_preview_truncates_and_trims() {
        let big = vec![b'x'; constants::MAX_STDERR_PREVIEW_BYTES + 100];
        let preview = stderr_preview(&big);
        assert_eq!(preview.len(), constants::MAX_STDERR_PREVIEW_BYTES);
    }

    #[test]
    fn stderr_preview_short_passthrough() {
        assert_eq!(stderr_preview(b"  boom  "), "boom");
    }
}
