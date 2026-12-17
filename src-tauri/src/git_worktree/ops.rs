//! 工作树域用到的 git 子命令（固定参数，经共享运行器执行）。

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use crate::git_status::exec::{run_git_with_timeout, stderr_preview, GitOutput, GitRunError};
use crate::security::path_norm::external_string;

use super::{WorktreeError, ERROR_GIT_FAILED};

/// 检出整棵工作树、提交大批改动都可能远超状态查询的 5 秒。
const GIT_TIMEOUT: Duration = Duration::from_secs(120);
const AGENT_USER_NAME: &str = "user.name=StablEdge Agent";
const AGENT_USER_EMAIL: &str = "user.email=agent@stabledge.local";
/// 提交撞上别的进程写对象库或占着 index.lock 时，等一下再试；总共试这么多次。
const COMMIT_ATTEMPTS: u32 = 3;
const COMMIT_RETRY_DELAY: Duration = Duration::from_millis(400);
/// git 报这些错多半是并发写竞争，重试能过。
const TRANSIENT_COMMIT_ERRORS: &[&str] =
    &["unable to write file", "index.lock", "Permission denied"];
/// 工作树放在用户数据目录深处（沙箱根约 170 字符），再加仓库内的相对路径很容易超过 Windows 的
/// MAX_PATH。逐条命令注入而不写进仓库配置：`worktree add` 时新工作树还不存在，也不改用户仓库的配置。
pub(super) const LONG_PATHS_CONFIG: [&str; 2] = ["-c", super::long_paths::LONG_PATHS_ARG];

/// 本域所有 git 命令的完整参数：前面统一带上 [`LONG_PATHS_CONFIG`]。
pub(super) fn with_domain_config<'a>(args: &[&'a str]) -> Vec<&'a str> {
    let mut full = Vec::with_capacity(LONG_PATHS_CONFIG.len() + args.len());
    full.extend_from_slice(&LONG_PATHS_CONFIG);
    full.extend_from_slice(args);
    full
}

async fn run(args: &[&str], cwd: &Path) -> Result<GitOutput, WorktreeError> {
    run_with_env(args, cwd, &[], GIT_TIMEOUT).await
}

/// 带环境变量与自定超时的 git（影子仓库用 `GIT_DIR` / `GIT_WORK_TREE` 指向用户项目）。
pub(super) async fn run_with_env(
    args: &[&str],
    cwd: &Path,
    envs: &[(&str, &str)],
    limit: Duration,
) -> Result<GitOutput, WorktreeError> {
    run_git_with_timeout(&with_domain_config(args), cwd, envs, limit)
        .await
        .map_err(|error| match error {
            GitRunError::NotFound => WorktreeError::unavailable("未找到 git 可执行文件"),
            GitRunError::Io(message) => WorktreeError::new(
                ERROR_GIT_FAILED,
                format!("git {} 执行失败: {message}", args[0]),
            ),
            GitRunError::Timeout => {
                WorktreeError::new(ERROR_GIT_FAILED, format!("git {} 超时", args[0]))
            }
        })
}

pub(super) async fn run_ok(args: &[&str], cwd: &Path) -> Result<String, WorktreeError> {
    let out = run(args, cwd).await?;
    if out.exit_code != Some(0) {
        return Err(WorktreeError::new(
            ERROR_GIT_FAILED,
            format!(
                "git {} 退出码 {:?}: {}",
                args.join(" "),
                out.exit_code,
                stderr_preview(&out.stderr)
            ),
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// 原样返回退出码与输出（合并冲突等「非零但正常」的结果由调用方判断）。
pub(super) async fn run_raw(args: &[&str], cwd: &Path) -> Result<GitOutput, WorktreeError> {
    run(args, cwd).await
}

/// 以 agent 身份执行会写提交的子命令（merge / commit-tree），与 [`commit_all`] 共用对象库锁。
pub(super) async fn run_as_agent(args: &[&str], cwd: &Path) -> Result<GitOutput, WorktreeError> {
    let _guard = object_write_lock().lock().await;
    let mut full = vec!["-c", AGENT_USER_NAME, "-c", AGENT_USER_EMAIL];
    full.extend_from_slice(args);
    run(&full, cwd).await
}

async fn stdout_if_ok(args: &[&str], cwd: &Path) -> Result<Option<String>, WorktreeError> {
    let out = run(args, cwd).await?;
    Ok((out.exit_code == Some(0)).then(|| String::from_utf8_lossy(&out.stdout).trim().to_string()))
}

pub(super) async fn toplevel(dir: &Path) -> Result<Option<PathBuf>, WorktreeError> {
    Ok(stdout_if_ok(&["rev-parse", "--show-toplevel"], dir)
        .await?
        .filter(|s| !s.is_empty())
        .map(PathBuf::from))
}

/// 主工作树的根：用户分支工作树、Fork 工作树与主工作区共用同一个对象库，按它找沙箱池。
/// 拿不到公共目录（裸仓库等）时退回 `dir` 所在工作树的根。
pub(super) async fn main_root(dir: &Path) -> Result<Option<PathBuf>, WorktreeError> {
    let Some(top) = toplevel(dir).await? else {
        return Ok(None);
    };
    let common = stdout_if_ok(
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        dir,
    )
    .await?
    .map(PathBuf::from);
    let main = common
        .filter(|c| c.file_name().is_some_and(|n| n == ".git"))
        .and_then(|c| c.parent().map(Path::to_path_buf))
        .filter(|p| p.is_dir());
    let norm = |p: &Path| {
        let text = crate::security::path_norm::norm(p)
            .to_string_lossy()
            .replace('\\', "/");
        if cfg!(windows) {
            text.to_lowercase()
        } else {
            text
        }
    };
    // 本身就在主工作树里：沿用 `--show-toplevel` 的写法，池的键与之前一致。
    Ok(Some(match main {
        Some(main) if norm(&main) != norm(&top) => main,
        _ => top,
    }))
}

/// 项目还不是仓库时的提示：打开项目不再自动 `git init`，要用户先在状态栏启用版本管理。
pub(super) const NOT_A_REPO_MESSAGE: &str = "项目还没有启用版本管理（不是 git 仓库），隔离工作树不可用：请提示用户先在窗口底部状态栏点击「启用版本管理」";

/// 取仓库根；项目不是仓库时给出「先启用版本管理」的提示。
pub(super) async fn require_toplevel(dir: &Path) -> Result<PathBuf, WorktreeError> {
    toplevel(dir)
        .await?
        .ok_or_else(|| WorktreeError::unavailable(NOT_A_REPO_MESSAGE))
}

pub(super) async fn head(repo: &Path) -> Result<Option<String>, WorktreeError> {
    stdout_if_ok(&["rev-parse", "--verify", "--quiet", "HEAD"], repo).await
}

pub(super) async fn has_unmerged(repo: &Path) -> Result<bool, WorktreeError> {
    Ok(!run_ok(&["ls-files", "--unmerged"], repo).await?.is_empty())
}

pub(super) async fn is_dirty(dir: &Path) -> Result<bool, WorktreeError> {
    Ok(!run_ok(&["status", "--porcelain"], dir).await?.is_empty())
}

pub(super) async fn add(
    repo: &Path,
    branch: &str,
    dir: &Path,
    base: &str,
) -> Result<(), WorktreeError> {
    let dir = external_string(dir);
    run_ok(&["worktree", "add", "-b", branch, &dir, base], repo)
        .await
        .map(drop)
}

/// 分支工作树检出的分支从哪来。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BranchSource {
    /// 已有的本地分支。
    Existing,
    /// 从当前 HEAD 新建。
    Create,
    /// 从远程分支（如 `origin/release`）新建同名跟踪分支。
    Track(String),
}

/// 被别的工作树占用时 git 的提示（各版本措辞不同）。
const BRANCH_IN_USE_MARKS: &[&str] = &["already checked out", "already used by worktree"];

/// 为用户分支加一份工作树。分支名已由调用方校验（不以 `-` 开头、`check-ref-format` 通过）。
pub(super) async fn add_branch(
    repo: &Path,
    dir: &Path,
    branch: &str,
    source: &BranchSource,
) -> Result<(), WorktreeError> {
    let dir = external_string(dir);
    let args: Vec<&str> = match source {
        BranchSource::Existing => vec!["worktree", "add", &dir, branch],
        BranchSource::Create => vec!["worktree", "add", "-b", branch, &dir, "HEAD"],
        BranchSource::Track(remote) => {
            vec!["worktree", "add", "--track", "-b", branch, &dir, remote]
        }
    };
    let out = run(&args, repo).await?;
    if out.exit_code == Some(0) {
        return Ok(());
    }
    let preview = stderr_preview(&out.stderr);
    let lower = String::from_utf8_lossy(&out.stderr).to_lowercase();
    let code = if BRANCH_IN_USE_MARKS.iter().any(|m| lower.contains(m)) {
        super::user_branch::ERROR_BRANCH_IN_USE
    } else {
        ERROR_GIT_FAILED
    };
    Err(WorktreeError::new(
        code,
        format!("git worktree add 失败: {preview}"),
    ))
}

/// 所有工作树共用主仓库的对象库：Windows 上几个 `git add` 同时写同一个松散对象会报
/// "Permission denied"（5a 压测复现）。本进程内的提交串行；子代理自己在终端跑的 git 不经这里，
/// 撞上了靠重试。
pub(super) fn object_write_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

pub(super) async fn commit_all(dir: &Path, message: &str) -> Result<(), WorktreeError> {
    let _guard = object_write_lock().lock().await;
    let mut attempt = 1;
    loop {
        match add_and_commit(dir, message).await {
            Err(error)
                if attempt < COMMIT_ATTEMPTS
                    && TRANSIENT_COMMIT_ERRORS
                        .iter()
                        .any(|marker| error.message.contains(marker)) =>
            {
                attempt += 1;
                tokio::time::sleep(COMMIT_RETRY_DELAY).await;
            }
            done => return done,
        }
    }
}

async fn add_and_commit(dir: &Path, message: &str) -> Result<(), WorktreeError> {
    run_ok(&["add", "-A"], dir).await?;
    run_ok(
        &[
            "-c",
            AGENT_USER_NAME,
            "-c",
            AGENT_USER_EMAIL,
            "commit",
            "--no-verify",
            "-m",
            message,
        ],
        dir,
    )
    .await
    .map(drop)
}

pub(super) async fn commit_count(
    repo: &Path,
    base: &str,
    branch: &str,
) -> Result<u32, WorktreeError> {
    let range = format!("{base}..{branch}");
    let text = run_ok(&["rev-list", "--count", &range], repo).await?;
    text.parse()
        .map_err(|_| WorktreeError::new(ERROR_GIT_FAILED, format!("无法解析提交数: {text}")))
}

pub(super) async fn diff_stat(
    repo: &Path,
    base: &str,
    branch: &str,
) -> Result<String, WorktreeError> {
    run_ok(&["diff", "--stat", base, branch], repo).await
}

/// 移除工作树；git 拒绝时（文件被占用、记录已损坏）退回直接删目录再 prune。
pub(super) async fn remove(repo: &Path, dir: &Path) {
    let dir_text = external_string(dir);
    if let Err(error) = run_ok(&["worktree", "remove", "--force", &dir_text], repo).await {
        tracing::warn!(%error, "git worktree remove failed; deleting directory");
    }
    if dir.exists() {
        if let Err(error) = std::fs::remove_dir_all(dir) {
            tracing::warn!(%error, "worktree directory removal failed");
        }
    }
    if let Err(error) = run_ok(&["worktree", "prune"], repo).await {
        tracing::warn!(%error, "git worktree prune failed");
    }
}

pub(super) async fn delete_branch(repo: &Path, branch: &str) {
    if let Err(error) = run_ok(&["branch", "-D", branch], repo).await {
        tracing::warn!(%error, "empty worktree branch deletion failed");
    }
}
