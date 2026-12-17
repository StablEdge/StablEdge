//! `git_ops` 写链的 git 执行适配：在共享中性运行器
//! ([`crate::git_status::exec::run_git_envs`]) 之上叠加写链语义——错误码映射、
//! `index.lock` 锁竞争有限重试（E3）。

use std::path::Path;

use tokio::time::{sleep, Duration};

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::{run_git_envs, stderr_preview, GitOutput, GitRunError};

use super::codes;
use super::constants as c;

/// 把中性 [`GitRunError`] 映射为写链错误码。
fn map_run_err(op: &str, code: &'static str, e: GitRunError) -> GitStatusError {
    match e {
        GitRunError::NotFound => {
            GitStatusError::new(codes::GIT_NOT_FOUND, format!("git {op}: 未找到 git 可执行"))
        }
        GitRunError::Io(msg) => GitStatusError::new(code, format!("git {op} 执行失败: {msg}")),
        GitRunError::Timeout => GitStatusError::retryable(codes::TIMEOUT, format!("git {op} 超时")),
    }
}

/// 运行一条 git 子命令并要求 exit_code == 0，否则按 `code` 报错；带 `index.lock`
/// 锁竞争的有限重试（仅瞬时失败重试，E3）。返回原始 [`GitOutput`] 供调用方判读。
/// `envs` 额外注入子进程环境（生产传空，测试用来隔离全局配置）。
pub(super) async fn run_strict_envs(
    args: &[&str],
    cwd: &Path,
    envs: &[(&str, &str)],
    code: &'static str,
    op: &str,
) -> Result<GitOutput, GitStatusError> {
    let mut attempt = 0u32;
    loop {
        let out = run_git_envs(args, cwd, envs)
            .await
            .map_err(|e| map_run_err(op, code, e))?;
        if out.exit_code == Some(0) {
            return Ok(out);
        }
        let locked = String::from_utf8_lossy(&out.stderr).contains(c::GIT_LOCK_MARKER);
        if locked && attempt < c::LOCK_RETRY_MAX {
            attempt += 1;
            sleep(Duration::from_millis(
                c::LOCK_RETRY_BACKOFF_MS * u64::from(attempt),
            ))
            .await;
            continue;
        }
        return Err(GitStatusError::new(
            code,
            format!(
                "git {op} 退出码 {:?}: {}",
                out.exit_code,
                stderr_preview(&out.stderr)
            ),
        ));
    }
}

/// 运行一条带环境变量的 git 子命令，不强制 exit_code（调用方自行判读）。
pub(super) async fn run_lenient_envs(
    args: &[&str],
    cwd: &Path,
    envs: &[(&str, &str)],
    code: &'static str,
    op: &str,
) -> Result<GitOutput, GitStatusError> {
    run_git_envs(args, cwd, envs)
        .await
        .map_err(|e| map_run_err(op, code, e))
}
