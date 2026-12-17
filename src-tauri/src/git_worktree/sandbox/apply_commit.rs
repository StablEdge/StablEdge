//! `integration_apply(commit=true)`：写入、提交，提交失败时回滚（§2.4.7）。
//!
//! 这条路径不登记「本对话改动」，所以写入前先记下每个文件的原样（原内容、原本不存在、将被删除），
//! 写入或 `git commit` 失败时按记录把工作区与暂存区恢复到写入前，返回 [`ERROR_APPLY_COMMIT_ROLLED_BACK`]；
//! 回滚本身也失败时不静默：把这批写入补登记进「本对话改动」（用户仍可按批次撤销），返回
//! [`ERROR_APPLY_ROLLBACK_FAILED`]。两种情况集成分支都不标为已应用。

use std::path::{Path, PathBuf};

use crate::edit_cache;
use crate::security::redaction::redact_and_truncate;

use super::super::{ops, WorktreeError, ERROR_GIT_FAILED};
use super::apply_batch::{new_batch_id, record_batch, write_one};
use super::{git, ERROR_APPLY_COMMIT_ROLLED_BACK, ERROR_APPLY_ROLLBACK_FAILED};

/// 带回给主 Agent 的提交失败原因最多这么多字符（脱敏后截断）。
const REASON_MAX_CHARS: usize = 400;
/// 删除类改动（`git diff --name-status` 的状态列）。
const STATUS_DELETED: char = 'D';

/// 要应用并提交的一批改动。
pub(super) struct CommitRequest<'a> {
    pub user_root: &'a Path,
    pub thread_id: &'a str,
    pub toplevel: &'a Path,
    /// 写入前执行根目录的 HEAD：回滚前确认提交没有落下。
    pub head: &'a str,
    /// 集成分支：取内容的来源，也是提交说明与回退批次的标签。
    pub branch: &'a str,
    pub changes: &'a [(char, String)],
}

/// 一个将被改动的文件在写入前的样子。
struct Prior {
    target: PathBuf,
    /// 写入前的内容；`None` = 原本不存在（这次新建）。
    before: Option<Vec<u8>>,
    permissions: Option<std::fs::Permissions>,
    /// 新建文件时原本不存在的上级目录（由深到浅），回滚时删掉其中空的。
    missing_dirs: Vec<PathBuf>,
}

/// 用户身份只提交这些路径（暂存区里用户其它的改动不带进去）。
async fn commit_paths(
    toplevel: &Path,
    paths: &[String],
    message: &str,
) -> Result<String, WorktreeError> {
    let mut add = vec!["add", "-A", "--"];
    add.extend(paths.iter().map(String::as_str));
    ops::run_ok(&add, toplevel).await?;
    let mut commit = vec!["commit", "-m", message, "--"];
    commit.extend(paths.iter().map(String::as_str));
    let out = ops::run_raw(&commit, toplevel).await?;
    if out.exit_code != Some(0) {
        return Err(WorktreeError::new(
            ERROR_GIT_FAILED,
            crate::git_status::exec::stderr_preview(&out.stderr),
        ));
    }
    ops::head(toplevel)
        .await?
        .ok_or_else(|| WorktreeError::new(ERROR_GIT_FAILED, "提交后读不到 HEAD"))
}

async fn capture(toplevel: &Path, target: PathBuf) -> Result<Prior, WorktreeError> {
    let io_error = |e: std::io::Error| {
        WorktreeError::new(
            ERROR_GIT_FAILED,
            format!("读取 {} 的原内容失败: {e}", target.display()),
        )
    };
    let before = match tokio::fs::read(&target).await {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(io_error(e)),
    };
    let permissions = match &before {
        Some(_) => Some(
            tokio::fs::metadata(&target)
                .await
                .map_err(io_error)?
                .permissions(),
        ),
        None => None,
    };
    let mut missing_dirs = Vec::new();
    if before.is_none() {
        let mut dir = target.parent();
        while let Some(current) = dir.filter(|d| *d != toplevel && !d.exists()) {
            missing_dirs.push(current.to_path_buf());
            dir = current.parent();
        }
    }
    Ok(Prior {
        target,
        before,
        permissions,
        missing_dirs,
    })
}

/// 写入并提交，返回提交号。失败时已回滚（或已补登记进「本对话改动」），见模块说明。
pub(super) async fn write_and_commit(req: CommitRequest<'_>) -> Result<String, WorktreeError> {
    let mut planned = Vec::with_capacity(req.changes.len());
    for (status, path) in req.changes {
        let content = match *status {
            STATUS_DELETED => None,
            _ => Some(git::worktree_blob(req.toplevel, req.branch, path).await?),
        };
        planned.push((path.clone(), content));
    }
    let mut priors = Vec::with_capacity(planned.len());
    for (path, _) in &planned {
        priors.push(capture(req.toplevel, req.toplevel.join(path)).await?);
    }
    let paths: Vec<String> = planned.iter().map(|(path, _)| path.clone()).collect();
    let written = async {
        for ((_, content), prior) in planned.into_iter().zip(&priors) {
            write_one(req.user_root, req.thread_id, None, &prior.target, content).await?;
        }
        let message = format!("stabledge: 应用 {}", req.branch);
        commit_paths(req.toplevel, &paths, &message).await
    };
    let error = match written.await {
        Ok(sha) => return Ok(sha),
        Err(error) => error,
    };
    let reason = redact_and_truncate(&error.message, REASON_MAX_CHARS);
    let rollback_error = match rollback(req.toplevel, req.head, &priors, &paths).await {
        Ok(()) => {
            return Err(WorktreeError::new(
                ERROR_APPLY_COMMIT_ROLLED_BACK,
                format!(
                    "提交失败，已回滚：写入的 {} 个文件与暂存区已恢复到应用前，集成分支仍待应用，\
                     处理好原因后可以再次应用。提交失败原因：{reason}",
                    paths.len()
                ),
            ));
        }
        Err(rollback_error) => redact_and_truncate(rollback_error, REASON_MAX_CHARS),
    };
    tracing::warn!(%rollback_error, "apply commit failed and rollback failed");
    // 尽量取消暂存：用户之后按批次撤销文件时，暂存区里不再留着这批内容。
    if let Err(error) = unstage(req.toplevel, &paths).await {
        tracing::warn!(%error, "fallback unstage failed");
    }
    let registered = match register(req.user_root, req.thread_id, req.branch, &priors).await {
        Ok(batch_id) => format!("改动已登记进「本对话改动」（批次 {batch_id}），可以在那里撤销"),
        Err(register_error) => format!(
            "登记「本对话改动」也失败（{}），请手动检查这些文件：{}",
            redact_and_truncate(register_error, REASON_MAX_CHARS),
            paths.join(", ")
        ),
    };
    Err(WorktreeError::new(
        ERROR_APPLY_ROLLBACK_FAILED,
        format!("提交失败，回滚也失败（{rollback_error}）：{registered}。提交失败原因：{reason}"),
    ))
}

/// 撤销这批写入：确认没有提交落下，取消暂存，逐个文件恢复原样，最后确认这些路径都干净了。
async fn rollback(
    toplevel: &Path,
    head: &str,
    priors: &[Prior],
    paths: &[String],
) -> Result<(), String> {
    if injected_fault(toplevel) {
        return Err("注入的回滚故障".to_string());
    }
    let current = ops::head(toplevel).await.map_err(|e| e.message)?;
    if current.as_deref() != Some(head) {
        return Err("HEAD 已经变化，不能确定提交是否落下".to_string());
    }
    unstage(toplevel, paths).await.map_err(|e| e.message)?;
    let failed: Vec<String> = priors
        .iter()
        .filter_map(|prior| restore(prior).err())
        .collect();
    if !failed.is_empty() {
        return Err(failed.join("; "));
    }
    let dirty = git::dirty_paths(toplevel).await.map_err(|e| e.message)?;
    let left: Vec<&str> = paths
        .iter()
        .filter(|path| dirty.contains(path))
        .map(String::as_str)
        .collect();
    if !left.is_empty() {
        return Err(format!("恢复后仍有改动：{}", left.join(", ")));
    }
    Ok(())
}

/// 应用前这些路径在暂存区里与 HEAD 一致（重叠检查保证），只要取消暂存就回到原样。
/// 没有暂存任何东西时（例如 `index.lock` 被占用导致 `git add` 失败）不碰暂存区。
async fn unstage(toplevel: &Path, paths: &[String]) -> Result<(), WorktreeError> {
    let mut staged = vec![
        "--literal-pathspecs",
        "diff",
        "--cached",
        "--name-only",
        "--",
    ];
    staged.extend(paths.iter().map(String::as_str));
    if ops::run_ok(&staged, toplevel).await?.is_empty() {
        return Ok(());
    }
    let mut reset = vec!["--literal-pathspecs", "reset", "-q", "--"];
    reset.extend(paths.iter().map(String::as_str));
    ops::run_ok(&reset, toplevel).await.map(drop)
}

fn restore(prior: &Prior) -> Result<(), String> {
    let describe = |e: std::io::Error| format!("恢复 {} 失败: {e}", prior.target.display());
    let Some(bytes) = &prior.before else {
        match std::fs::remove_file(&prior.target) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(describe(e)),
            _ => {}
        }
        for dir in &prior.missing_dirs {
            match std::fs::remove_dir(dir) {
                Err(e)
                    if !matches!(
                        e.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::DirectoryNotEmpty
                    ) =>
                {
                    return Err(describe(e));
                }
                _ => {}
            }
        }
        return Ok(());
    };
    if let Some(parent) = prior.target.parent() {
        std::fs::create_dir_all(parent).map_err(describe)?;
    }
    std::fs::write(&prior.target, bytes).map_err(describe)?;
    if let Some(permissions) = &prior.permissions {
        std::fs::set_permissions(&prior.target, permissions.clone()).map_err(describe)?;
    }
    Ok(())
}

/// 回滚失败时的退路：按写入前的原样登记一个应用批次，用户在「本对话改动」里能整批撤销。
async fn register(
    user_root: &Path,
    thread_id: &str,
    label: &str,
    priors: &[Prior],
) -> Result<String, String> {
    let batch_id = new_batch_id();
    for prior in priors {
        let (root, thread, batch, target, before) = (
            user_root.to_path_buf(),
            thread_id.to_string(),
            batch_id.clone(),
            prior.target.clone(),
            prior.before.clone(),
        );
        tokio::task::spawn_blocking(move || {
            edit_cache::snapshot_for_batch_from(&root, &thread, &batch, &target, before.as_deref())
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{}: {e}", prior.target.display()))?;
        let after = tokio::fs::read(&prior.target).await.unwrap_or_default();
        let before = prior.before.clone().unwrap_or_default();
        if let Err(error) =
            edit_cache::record_write_churn_async(user_root, thread_id, &prior.target, before, after)
                .await
        {
            tracing::warn!(%error, "fallback apply churn not recorded");
        }
    }
    record_batch(user_root, thread_id, &batch_id, label);
    Ok(batch_id)
}

#[cfg(test)]
fn injected_fault(toplevel: &Path) -> bool {
    fault::take(toplevel)
}

#[cfg(not(test))]
fn injected_fault(_toplevel: &Path) -> bool {
    false
}

/// 测试注入：让指定仓库的下一次回滚失败。
#[cfg(test)]
pub(super) mod fault {
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    static FAIL_ROLLBACK: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

    pub(in super::super) fn fail_next_rollback(toplevel: &Path) {
        FAIL_ROLLBACK
            .lock()
            .expect("rollback fault list poisoned")
            .push(toplevel.to_path_buf());
    }

    pub(super) fn take(toplevel: &Path) -> bool {
        let mut armed = FAIL_ROLLBACK.lock().expect("rollback fault list poisoned");
        let found = armed
            .iter()
            .position(|root| super::super::repo_scope::same_dir(root, toplevel));
        found.map(|index| armed.remove(index)).is_some()
    }
}
