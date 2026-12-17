//! 集成分支：把子代理分支合进本对话的 `stabledge/<短 id>/integration`（§2.4.2 第 5 步）。
//! 每个仓库一条：任务分支记着自己的 `repo_key`，合并自动落到同一仓库的集成分支。
//!
//! 合并在集成分支自己的沙箱槽位里做，不碰用户的工作区和分支。冲突时中止这次合并、集成分支回到合并前，
//! 返回冲突文件并记为「待解决」；之后的重放与收尾见 `integration_pending.rs`。

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use specta::Type;

use crate::storage::db::subagent_branch::{
    self as branches, BranchRow, PendingMerge, INTEGRATION_NAME, STATE_APPLIED, STATE_MERGED,
};

use super::super::{ops, WorktreeError};
use super::pool::{acquire, dequeue, AcquireOutcome};
use super::release::{release, summary};
use super::{
    branches as branch_ops, git, now_ms, repo_scope, with_db, ERROR_INTEGRATION_BASE_MISMATCH,
    ERROR_INTEGRATION_PENDING, ERROR_POOL_FULL, ERROR_UNKNOWN_BRANCH,
};

pub const STRATEGY_MERGE: &str = "merge";
pub const STRATEGY_SQUASH: &str = "squash";
/// 合并要占集成分支的槽位；池满时最多等这么久。
const MERGE_SLOT_WAIT: Duration = Duration::from_secs(20);
/// 待解决合并来自执行根目录的新提交（应用前同步）时的来源名。
pub(super) const PENDING_FROM_HEAD: &str = "HEAD";

#[derive(Debug, Serialize, Type)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum BranchMergeOutcome {
    Merged {
        name: String,
        integration: String,
        commits: u32,
        diff_stat: String,
    },
    /// 合并已中止、集成分支回到合并前；派子代理到 `branch="integration"` 解决。
    Conflict {
        name: String,
        integration: String,
        conflict_files: Vec<String>,
    },
}

fn normalize_strategy(strategy: &str) -> Result<&'static str, WorktreeError> {
    match strategy.trim() {
        "" | STRATEGY_MERGE => Ok(STRATEGY_MERGE),
        STRATEGY_SQUASH => Ok(STRATEGY_SQUASH),
        other => Err(WorktreeError::unavailable(format!(
            "strategy 只能是 {STRATEGY_MERGE} 或 {STRATEGY_SQUASH}，收到 `{other}`"
        ))),
    }
}

/// 在槽位里发起合并；`commit=false` 时停在合并中（冲突标记或已暂存的结果留给子代理）。
/// 返回冲突文件（空 = 干净）。
pub(super) async fn start_merge(
    dir: &Path,
    pending: &PendingMerge,
    commit: bool,
) -> Result<Vec<String>, WorktreeError> {
    let message = format!("stabledge: 合并 {}", pending.name);
    let mut args = vec!["merge"];
    if pending.strategy == STRATEGY_SQUASH {
        args.push("--squash");
    } else {
        args.extend(["--no-ff", "--no-edit", "-m", &message]);
        if !commit {
            args.push("--no-commit");
        }
    }
    args.push(&pending.rev);
    let out = ops::run_as_agent(&args, dir).await?;
    let conflicts = git::unmerged_files(dir).await?;
    if out.exit_code != Some(0) && conflicts.is_empty() {
        return Err(WorktreeError::new(
            super::super::ERROR_GIT_FAILED,
            format!(
                "git merge 失败: {}",
                crate::git_status::exec::stderr_preview(&out.stderr)
            ),
        ));
    }
    if conflicts.is_empty()
        && commit
        && pending.strategy == STRATEGY_SQUASH
        && ops::is_dirty(dir).await?
    {
        let message = format!("stabledge: squash {}", pending.name);
        ops::run_as_agent(&["commit", "--no-verify", "-m", &message], dir).await?;
    }
    Ok(conflicts)
}

/// 中止合并，槽位回到合并前。
pub(super) async fn abort_merge(dir: &Path) -> Result<(), WorktreeError> {
    let _ = ops::run_raw(&["merge", "--abort"], dir).await;
    git::discard(dir).await
}

/// 在集成分支的槽位里把 `pending` 合进来；冲突时中止并记为待解决。
pub(super) async fn merge_in_slot(
    user_root: &Path,
    origin_root: &Path,
    integration: &BranchRow,
    pending: PendingMerge,
) -> Result<Vec<String>, WorktreeError> {
    let thread_id = &integration.thread_id;
    let acquired = match acquire(
        user_root,
        thread_id,
        origin_root,
        Some(INTEGRATION_NAME),
        None,
        MERGE_SLOT_WAIT,
    )
    .await?
    {
        AcquireOutcome::Acquired(acquired) => acquired,
        AcquireOutcome::Queued(queued) => {
            dequeue(&queued.ticket);
            return Err(WorktreeError::new(
                ERROR_POOL_FULL,
                format!(
                    "沙箱池已满（{} 个在用、{} 个 held），合并需要一个槽位：先合并或丢弃已交付的分支",
                    queued.busy, queued.held
                ),
            ));
        }
    };
    let dir = super::super::subagent_overlay(&acquired.scope_id)
        .map(|overlay| overlay.worktree_dir.clone())
        .unwrap_or_default();
    let merged = start_merge(&dir, &pending, true).await;
    let conflicts = match &merged {
        Ok(files) if !files.is_empty() => {
            abort_merge(&dir).await?;
            files.clone()
        }
        Ok(_) => Vec::new(),
        Err(_) => {
            let _ = abort_merge(&dir).await;
            Vec::new()
        }
    };
    let released = release(user_root, &acquired.scope_id, true, "").await;
    merged?;
    released?;
    if !conflicts.is_empty() {
        with_db(user_root, |conn| {
            branches::set_pending(conn, integration.key(), Some(&pending), now_ms())
        })?;
    }
    Ok(conflicts)
}

/// `branch_merge`：把本对话的任务分支合进集成分支（没有就从任务分支的起点建出）。
/// `origin_root` 为空时（卡片上的操作）用任务分支建立时的执行根目录。
pub async fn merge(
    user_root: &Path,
    thread_id: &str,
    origin_root: Option<&Path>,
    name: &str,
    strategy: &str,
) -> Result<BranchMergeOutcome, WorktreeError> {
    let strategy = normalize_strategy(strategy)?;
    let name = name.trim();
    if name == INTEGRATION_NAME {
        return Err(WorktreeError::new(
            ERROR_UNKNOWN_BRANCH,
            "集成分支不能合进它自己",
        ));
    }
    let task = branch_ops::find(user_root, thread_id, name)?;
    let origin_root = origin_root.map_or_else(|| PathBuf::from(&task.base_root), Path::to_path_buf);
    // 合并读的是分支 ref，不需要它的槽位：先归还，池满时合并也有地方做。
    branch_ops::free_slot(user_root, &task).await?;
    let existing = with_db(user_root, |conn| {
        branches::get_integration(conn, thread_id, &task.repo_key)
    })?;
    let integration = match existing {
        Some(row) if row.pending.is_some() => {
            return Err(WorktreeError::new(
                ERROR_INTEGRATION_PENDING,
                format!(
                    "集成分支上合并 `{}` 的冲突还没解决：先派子代理到 branch=\"integration\" 解决，再合并下一个",
                    row.pending.as_ref().map(|p| p.name.as_str()).unwrap_or_default()
                ),
            ));
        }
        // 上一轮已应用到工作区：从这个任务分支的起点重新开一条集成分支。
        Some(row) if row.state == STATE_APPLIED => {
            branch_ops::free_slot(user_root, &row).await?;
            branch_ops::create_integration(user_root, &task).await?
        }
        Some(row)
            if !repo_scope::same_dir(Path::new(&row.base_root), Path::new(&task.base_root)) =>
        {
            return Err(WorktreeError::new(
                ERROR_INTEGRATION_BASE_MISMATCH,
                format!(
                    "这个仓库现有的集成分支 base_root={}，任务分支 `{}` 的 base_root={}（同一仓库的两个检出）：\
                     先 integration_apply 或 branch_delete integration，再合并",
                    row.base_root, task.name, task.base_root
                ),
            ));
        }
        Some(row) => row,
        None => branch_ops::create_integration(user_root, &task).await?,
    };
    let pending = PendingMerge {
        rev: task.branch.clone(),
        name: task.name.clone(),
        strategy: strategy.to_string(),
    };
    let conflict_files = merge_in_slot(user_root, &origin_root, &integration, pending).await?;
    if !conflict_files.is_empty() {
        return Ok(BranchMergeOutcome::Conflict {
            name: task.name,
            integration: integration.branch,
            conflict_files,
        });
    }
    with_db(user_root, |conn| {
        branches::set_state(conn, task.key(), STATE_MERGED, now_ms())
    })?;
    let (commits, diff_stat) = summary(
        Path::new(&integration.repo_root),
        &integration.base_commit,
        &integration.branch,
    )
    .await?;
    Ok(BranchMergeOutcome::Merged {
        name: task.name,
        integration: integration.branch,
        commits,
        diff_stat,
    })
}
