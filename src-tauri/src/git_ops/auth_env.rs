//! 写链 / 网络操作的执行上下文：成员仓库绑定、非交互环境、失败分类。
//!
//! 凭据原则「只借用，不保管」：不读写任何密码，只保证 git 不会卡在交互提示上
//! （`GIT_TERMINAL_PROMPT=0`、按需 `BatchMode=yes`），并把失败输出分类成可引导
//! 用户的错误码。用户自定义了 SSH 程序（`GIT_SSH_COMMAND` / `GIT_SSH` /
//! `core.sshCommand`，如 TortoiseGit 的 plink）时不覆盖，只靠超时兜底。

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::{run_git_with_timeout, stderr_preview, GitOutput, GitRunError};
use crate::git_status::member_scope::member_git_env;

use super::codes;
use super::repo_lock::{CancelSignal, RepoGuard};
use super::sync_constants as sc;

/// 绑定到单个成员仓库的执行上下文。
pub(super) struct RepoCtx {
    pub root: PathBuf,
    envs: Vec<(String, String)>,
    cancel: Option<CancelSignal>,
}

impl RepoCtx {
    /// 成员根必须自带 `.git`（不向上穿透到外层仓库）。
    pub fn open(root: &Path) -> Result<Self, GitStatusError> {
        let Some(env) = member_git_env(root)? else {
            return Err(GitStatusError::new(
                codes::NOT_A_REPO,
                format!("{} 不是独立的 git 仓库", root.display()),
            ));
        };
        let mut envs: Vec<(String, String)> = env
            .pairs()
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        envs.extend(
            sc::NON_INTERACTIVE_ENV
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string())),
        );
        Ok(Self {
            root: root.to_path_buf(),
            envs,
            cancel: None,
        })
    }

    /// 允许 `git_cancel` 打断本上下文后续的 git 子进程（网络操作与提交）。
    pub fn attach_cancel(&mut self, guard: &RepoGuard) {
        self.cancel = Some(guard.cancel_signal());
    }

    /// 追加 / 覆盖一个子进程环境变量（如提交钩子的 PATH）。
    pub fn set_env(&mut self, key: &str, value: String) {
        self.envs.retain(|(k, _)| k != key);
        self.envs.push((key.to_string(), value));
    }

    /// 网络操作前调用：用户没有自定义 SSH 程序时注入 BatchMode。
    pub async fn enable_network(&mut self) {
        if user_ssh_override(&self.root, &self.env_pairs()).await {
            return;
        }
        self.envs.push((
            sc::ENV_GIT_SSH_COMMAND.to_string(),
            sc::SSH_BATCH_COMMAND.to_string(),
        ));
    }

    pub fn env_pairs(&self) -> Vec<(&str, &str)> {
        self.envs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect()
    }

    /// 运行 git，不强制退出码；spawn 失败 / 超时映射为错误码。
    pub async fn run(
        &self,
        args: &[&str],
        limit: Duration,
        code: &'static str,
        op: &str,
    ) -> Result<GitOutput, GitStatusError> {
        let envs = self.env_pairs();
        let task = run_git_with_timeout(args, &self.root, &envs, limit);
        let result = match self.cancel.clone() {
            Some(mut signal) => tokio::select! {
                result = task => result,
                // 丢弃 `task` 即触发 kill_on_drop，结束正在运行的 git。
                () = signal.cancelled() => {
                    return Err(GitStatusError::new(
                        codes::CANCELLED,
                        format!("git {op} 已取消"),
                    ));
                }
            },
            None => task.await,
        };
        result.map_err(|e| map_run_error(op, code, e))
    }

    /// 运行 git 并要求退出码为 0，否则按输出分类报错。
    pub async fn run_ok(
        &self,
        args: &[&str],
        limit: Duration,
        code: &'static str,
        op: &str,
    ) -> Result<GitOutput, GitStatusError> {
        let out = self.run(args, limit, code, op).await?;
        if out.exit_code == Some(0) {
            return Ok(out);
        }
        Err(classify_failure(&out, code, op))
    }
}

fn map_run_error(op: &str, code: &'static str, e: GitRunError) -> GitStatusError {
    match e {
        GitRunError::NotFound => {
            GitStatusError::new(codes::GIT_NOT_FOUND, format!("git {op}: 未找到 git 可执行"))
        }
        GitRunError::Io(msg) => GitStatusError::new(code, format!("git {op} 执行失败: {msg}")),
        GitRunError::Timeout => GitStatusError::retryable(codes::TIMEOUT, format!("git {op} 超时")),
    }
}

async fn user_ssh_override(root: &Path, envs: &[(&str, &str)]) -> bool {
    let env_set = |name: &str| std::env::var_os(name).is_some_and(|v| !v.is_empty());
    if env_set(sc::ENV_GIT_SSH_COMMAND) || env_set(sc::ENV_GIT_SSH) {
        return true;
    }
    let args = [
        super::constants::ARG_CONFIG,
        sc::ARG_GET,
        sc::CFG_CORE_SSH_COMMAND,
    ];
    let limit = crate::git_status::exec::DEFAULT_TIMEOUT;
    match run_git_with_timeout(&args, root, envs, limit).await {
        Ok(out) => out.exit_code == Some(0) && !out.stdout.trim_ascii().is_empty(),
        // 读不到配置时保守处理：不注入，避免覆盖用户的 SSH 程序。
        Err(_) => true,
    }
}

/// 合并 stdout + stderr 并小写，供特征串匹配。
pub(super) fn combined_lower(out: &GitOutput) -> String {
    let mut text = String::from_utf8_lossy(&out.stderr).to_lowercase();
    text.push('\n');
    text.push_str(&String::from_utf8_lossy(&out.stdout).to_lowercase());
    text
}

pub(super) fn has_any(text: &str, marks: &[&str]) -> bool {
    marks.iter().any(|m| text.contains(m))
}

/// 认证 / 指纹 / 网络失败映射为专用码；其余落到 `fallback`。消息带脱敏后的 stderr 预览。
pub(super) fn classify_failure(
    out: &GitOutput,
    fallback: &'static str,
    op: &str,
) -> GitStatusError {
    let text = combined_lower(out);
    let detail = format!("git {op}: {}", stderr_preview(&out.stderr));
    if has_any(&text, sc::MARK_HOST_KEY) {
        return GitStatusError::new(codes::HOST_KEY_UNKNOWN, detail);
    }
    if has_any(&text, sc::MARK_AUTH) {
        return GitStatusError::new(codes::AUTH_FAILED, detail);
    }
    if has_any(&text, sc::MARK_NETWORK) {
        return GitStatusError::retryable(codes::NETWORK, detail);
    }
    GitStatusError::new(fallback, detail)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn output(stderr: &str) -> GitOutput {
        GitOutput {
            exit_code: Some(128),
            stdout: Vec::new(),
            stderr: stderr.as_bytes().to_vec(),
        }
    }

    #[test]
    fn classifies_remote_failures() {
        let cases = [
            (
                "git@github.com: Permission denied (publickey).",
                codes::AUTH_FAILED,
            ),
            ("Host key verification failed.", codes::HOST_KEY_UNKNOWN),
            (
                "fatal: could not read Username for 'https://gitee.com': terminal prompts disabled",
                codes::AUTH_FAILED,
            ),
            ("remote: HTTP Basic: Access denied", codes::AUTH_FAILED),
            (
                "ssh: Could not resolve hostname gitlab.example.com",
                codes::NETWORK,
            ),
            (
                "fatal: unable to access: Could not resolve host: github.com",
                codes::NETWORK,
            ),
            ("fatal: something else", codes::SYNC_FAILED),
        ];
        for (stderr, code) in cases {
            let err = classify_failure(&output(stderr), codes::SYNC_FAILED, "fetch");
            assert_eq!(err.code, code, "{stderr}");
        }
    }

    #[test]
    fn network_failures_are_retryable() {
        let err = classify_failure(&output("Connection timed out"), codes::SYNC_FAILED, "fetch");
        assert!(err.retryable);
    }

    #[test]
    fn non_repo_root_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let err = RepoCtx::open(dir.path()).err().expect("plain dir");
        assert_eq!(err.code, codes::NOT_A_REPO);
    }
}
