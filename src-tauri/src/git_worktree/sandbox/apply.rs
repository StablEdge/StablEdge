//! `integration_apply`：把集成分支相对执行根目录 HEAD 的改动写进执行根目录（§2.4.2 第 6 步、§2.4.7）。
//!
//! 默认不暂存、不提交：每个文件写前记进主对话的「本对话改动」并登记为一个应用批次（`apply_batch.rs`），
//! 用户可以整批或逐个撤销，只退回这一批写入。`commit=true` 时只提交这些文件，
//! 用用户自己的 git 身份（需用户确认，审批在 sidecar）；提交失败时回滚写入（`apply_commit.rs`）。
//!
//! 执行根目录的 HEAD 在建分支之后前进了：先把 HEAD **合并**进集成分支再算改动。方案原写的是变基，
//! 但集成分支本身由多次 `--no-ff` 合并组成，变基会把这些合并提交拍平、丢掉逐个子代理的来源，所以改用合并；
//! 冲突时与 `branch_merge` 冲突一样记为待解决。

use std::path::{Path, PathBuf};

use serde::Serialize;
use specta::Type;

use crate::storage::db::subagent_branch::{
    self as branches, BranchKey, BranchRow, PendingMerge, STATE_APPLIED,
};

use super::super::{ops, WorktreeError, ERROR_GIT_FAILED};
use super::apply_batch::{new_batch_id, record_batch, write_one};
use super::apply_commit::{write_and_commit, CommitRequest};
use super::integration::{merge_in_slot, PENDING_FROM_HEAD, STRATEGY_MERGE};
use super::{
    branches as branch_ops, git, now_ms, repo_key, shadow, shadow_flow, with_db,
    ERROR_INTEGRATION_PENDING,
};

const STATUS_DELETED: char = 'D';

#[derive(Debug, Default, Clone)]
pub struct ApplyOptions {
    /// 应用后只提交这些文件（用户身份）。
    pub commit: bool,
    /// 执行根目录已切到别的分支时仍然应用到当前分支。
    pub target_branch_override: bool,
    /// `base_root` 已不存在时，用户在卡片上另选的同仓库目录。
    pub target_root: Option<PathBuf>,
    /// 应用哪个仓库的集成分支；本对话有多条待应用时必须给。
    pub repo_key: Option<String>,
    /// 对话执行根目录：`repo_required` 的候选写成相对它的路径。
    pub exec_root: Option<PathBuf>,
}

#[derive(Debug, Serialize, Type)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ApplyOutcome {
    Applied {
        integration: String,
        target_root: String,
        files: Vec<String>,
        /// 不提交时的应用批次，「本对话改动」里按它撤销。
        batch_id: Option<String>,
        committed: bool,
        commit: Option<String>,
        /// 保留字段，恒为 `None`：提交失败时改动已回滚，以 `apply_commit_rolled_back` /
        /// `apply_rollback_failed` 错误返回（前端类型不变）。
        commit_error: Option<String>,
        /// 非 git 项目（影子仓库）：改动只在「本对话改动」里，没有版本管理可提交。
        shadow: bool,
    },
    /// 把执行根目录的新提交合进集成分支时冲突：派子代理到 `branch="integration"` 解决后再应用。
    Conflict {
        integration: String,
        conflict_files: Vec<String>,
    },
    /// 用户自己的未提交改动与要应用的文件重叠，什么都没写。
    WorkspaceConflict {
        files: Vec<String>,
    },
    BaseBranchChanged {
        base_branch: Option<String>,
        current_branch: Option<String>,
    },
    BaseRootMissing {
        base_root: String,
    },
}

/// 应用目标：仍然存在、且属于集成分支所在仓库（非 git 项目：同一个影子仓库）的目录。
async fn target_root(
    user_root: &Path,
    base_root: &Path,
    override_root: Option<&Path>,
    repo: &str,
) -> Result<Option<PathBuf>, WorktreeError> {
    let root = override_root.unwrap_or(base_root);
    if !root.is_dir() {
        return Ok(None);
    }
    let key = match shadow::locate(user_root, root).await? {
        Some(shadow) => Some(shadow.key),
        None => ops::main_root(root).await?.map(|main| repo_key(&main)),
    };
    Ok((key.as_deref() == Some(repo)).then(|| root.to_path_buf()))
}

/// 应用完：集成分支标为已应用、归还它的槽位。
pub(super) async fn finish(
    user_root: &Path,
    thread_id: &str,
    row: &BranchRow,
) -> Result<(), WorktreeError> {
    let key = BranchKey {
        thread_id,
        ..row.key()
    };
    with_db(user_root, |conn| {
        branches::set_state(conn, key, STATE_APPLIED, now_ms())
    })?;
    if let Err(error) = branch_ops::free_slot(user_root, row).await {
        tracing::warn!(%error, "integration slot not freed after apply");
    }
    Ok(())
}

pub async fn apply(
    user_root: &Path,
    thread_id: &str,
    options: ApplyOptions,
) -> Result<ApplyOutcome, WorktreeError> {
    let row = branch_ops::integration_to_apply(
        user_root,
        thread_id,
        options.repo_key.as_deref(),
        options.exec_root.as_deref(),
    )?;
    if let Some(pending) = &row.pending {
        return Err(WorktreeError::new(
            ERROR_INTEGRATION_PENDING,
            format!(
                "集成分支上合并 `{}` 的冲突还没解决：先派子代理到 branch=\"integration\" 解决",
                pending.name
            ),
        ));
    }
    let Some(root) = target_root(
        user_root,
        Path::new(&row.base_root),
        options.target_root.as_deref(),
        &row.repo_key,
    )
    .await?
    else {
        return Ok(ApplyOutcome::BaseRootMissing {
            base_root: row.base_root,
        });
    };
    if shadow::is_shadow(Path::new(&row.repo_root)) {
        return shadow_flow::apply(user_root, row, &root, options.commit).await;
    }
    let current_branch = git::current_branch(&root).await?;
    if current_branch != row.base_branch && !options.target_branch_override {
        return Ok(ApplyOutcome::BaseBranchChanged {
            base_branch: row.base_branch,
            current_branch,
        });
    }
    let toplevel = ops::require_toplevel(&root).await?;
    let head = ops::head(&toplevel)
        .await?
        .ok_or_else(|| WorktreeError::new(ERROR_GIT_FAILED, "执行根目录还没有提交"))?;
    if !git::is_ancestor(&toplevel, &head, &row.branch).await? {
        let pending = PendingMerge {
            rev: head.clone(),
            name: PENDING_FROM_HEAD.to_string(),
            strategy: STRATEGY_MERGE.to_string(),
        };
        let conflict_files = merge_in_slot(user_root, &root, &row, pending).await?;
        if !conflict_files.is_empty() {
            return Ok(ApplyOutcome::Conflict {
                integration: row.branch,
                conflict_files,
            });
        }
    }
    let changes = git::changed_files(&toplevel, &head, &row.branch).await?;
    let dirty = git::dirty_paths(&toplevel).await?;
    let overlap: Vec<String> = changes
        .iter()
        .map(|(_, p)| p.clone())
        .filter(|p| dirty.contains(p))
        .collect();
    if !overlap.is_empty() {
        return Ok(ApplyOutcome::WorkspaceConflict { files: overlap });
    }
    let files: Vec<String> = changes.iter().map(|(_, path)| path.clone()).collect();
    let (batch_id, commit) = if options.commit && !changes.is_empty() {
        // 提交失败时已回滚（集成分支不标为已应用）或已补登记进「本对话改动」，都以错误返回。
        let sha = write_and_commit(CommitRequest {
            user_root,
            thread_id,
            toplevel: &toplevel,
            head: &head,
            branch: &row.branch,
            changes: &changes,
        })
        .await?;
        (None, Some(sha))
    } else {
        let batch_id = (!options.commit).then(new_batch_id);
        for (status, path) in &changes {
            let content = match *status {
                STATUS_DELETED => None,
                _ => Some(git::worktree_blob(&toplevel, &row.branch, path).await?),
            };
            let target = toplevel.join(path);
            write_one(user_root, thread_id, batch_id.as_deref(), &target, content).await?;
        }
        if let Some(id) = &batch_id {
            record_batch(user_root, thread_id, id, &row.branch);
        }
        (batch_id, None)
    };
    finish(user_root, thread_id, &row).await?;
    Ok(ApplyOutcome::Applied {
        integration: row.branch,
        target_root: toplevel.to_string_lossy().into_owned(),
        files,
        batch_id,
        committed: commit.is_some(),
        commit,
        commit_error: None,
        shadow: false,
    })
}
