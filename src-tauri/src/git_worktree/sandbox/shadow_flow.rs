//! 非 git 项目的建分支与应用（§2.4.4）。合并、槽位、集成与 git 项目共用，只有这两步不同：
//!
//! - 建分支：先刷新影子仓库快照，分支从快照切出；不支持 `base`（没有别的提交可选），
//!   也不需要 `include_uncommitted`（快照本来就是项目当前的全部文件）。
//! - 应用：再拍一次快照，快照不在集成分支历史里（用户之后改过文件）就先把它合进集成分支，
//!   然后只写集成分支相对快照改了的文件。写之前确认这些文件在快照之后没被用户再改过，
//!   否则返回 `workspace_conflict`、什么都不写。没有版本管理可提交，`commit=true` 返回 [`ERROR_NOT_A_GIT_REPO`]。

use std::path::Path;

use crate::security::path_norm::external_string;
use crate::storage::db::subagent_branch::{BranchRow, PendingMerge, KIND_TASK, STATE_OPEN};

use super::super::WorktreeError;
use super::apply::{finish, ApplyOutcome};
use super::apply_batch::{new_batch_id, record_batch, write_one};
use super::branches::{full_name, record, BranchCreated};
use super::integration::{merge_in_slot, PENDING_FROM_HEAD, STRATEGY_MERGE};
use super::shadow::{self, Shadow};
use super::{git, now_ms};

/// 非 git 项目要求提交。
pub const ERROR_NOT_A_GIT_REPO: &str = "not_a_git_repo";
const STATUS_DELETED: char = 'D';

pub(super) struct CreateRequest<'a> {
    pub thread_id: &'a str,
    pub origin_root: &'a Path,
    pub name: &'a str,
    pub base: Option<&'a str>,
    pub excludes: Option<&'a [String]>,
}

pub(super) async fn create(
    user_root: &Path,
    shadow: &Shadow,
    request: CreateRequest<'_>,
) -> Result<BranchCreated, WorktreeError> {
    let explicit_base = request
        .base
        .map(str::trim)
        .is_some_and(|b| !b.is_empty() && b != "HEAD");
    if explicit_base {
        return Err(WorktreeError::unavailable(
            "非 git 项目的分支只能从项目当前的文件建，不要传 base",
        ));
    }
    // 快照与落 ref 在同一段快照链临界区：中间插不进别的根快照和回收（`shadow_chain.rs`）。
    let _chain = super::shadow_chain::lock(&shadow.key).lock_owned().await;
    let snapshot = shadow::snapshot_in_chain(shadow, request.excludes).await?;
    let now = now_ms();
    let row = BranchRow {
        thread_id: request.thread_id.to_string(),
        name: request.name.to_string(),
        branch: full_name(request.thread_id, request.name),
        kind: KIND_TASK.to_string(),
        repo_key: shadow.key.clone(),
        repo_root: external_string(&shadow.git_dir),
        base_root: request.origin_root.to_string_lossy().into_owned(),
        base_branch: None,
        base_commit: snapshot.commit.clone(),
        state: STATE_OPEN.to_string(),
        pending: None,
        created_at_ms: now,
        updated_at_ms: now,
    };
    record(user_root, &row, &snapshot.commit).await?;
    Ok(BranchCreated {
        name: row.name,
        branch: row.branch,
        base_commit: row.base_commit,
        base_branch: None,
        base_root: row.base_root,
        base_dirty: false,
        dirty_files: Vec::new(),
        included_uncommitted: false,
        shadow: Some(snapshot),
    })
}

/// 把集成分支应用到非 git 项目 `root`（已确认属于这个影子仓库）。
pub(super) async fn apply(
    user_root: &Path,
    row: BranchRow,
    root: &Path,
    commit: bool,
) -> Result<ApplyOutcome, WorktreeError> {
    if commit {
        return Err(WorktreeError::new(
            ERROR_NOT_A_GIT_REPO,
            "项目不是 git 仓库，改动只能应用、不能提交：去掉 commit=true 再应用",
        ));
    }
    let Some(shadow) = shadow::from_record(Path::new(&row.repo_root), root, &row.repo_key) else {
        return Err(WorktreeError::unavailable("集成分支不在影子仓库里"));
    };
    let current = shadow::snapshot(&shadow, None).await?.commit;
    if !git::is_ancestor(&shadow.git_dir, &current, &row.branch).await? {
        let pending = PendingMerge {
            rev: current.clone(),
            name: PENDING_FROM_HEAD.to_string(),
            strategy: STRATEGY_MERGE.to_string(),
        };
        let conflict_files = merge_in_slot(user_root, root, &row, pending).await?;
        if !conflict_files.is_empty() {
            return Ok(ApplyOutcome::Conflict {
                integration: row.branch,
                conflict_files,
            });
        }
    }
    let changes = git::changed_files(&shadow.git_dir, &current, &row.branch).await?;
    // 快照之后用户又改了要写的文件（拍快照到这里的空窗）：不覆盖。
    let touched = shadow.changed_since(&current).await?;
    let overlap: Vec<String> = changes
        .iter()
        .map(|(_, path)| path.clone())
        .filter(|path| touched.contains(path))
        .collect();
    if !overlap.is_empty() {
        return Ok(ApplyOutcome::WorkspaceConflict { files: overlap });
    }
    let thread_id = row.thread_id.as_str();
    let batch_id = new_batch_id();
    let mut files = Vec::with_capacity(changes.len());
    for (status, path) in &changes {
        let content = match *status {
            STATUS_DELETED => None,
            _ => Some(shadow.blob(&row.branch, path).await?),
        };
        // 按用户看到的项目路径写（不用规范化后的 `\\?\` 形式），「本对话改动」里的路径才对得上。
        let target = root.join(path);
        write_one(user_root, thread_id, Some(&batch_id), &target, content).await?;
        files.push(path.clone());
    }
    record_batch(user_root, thread_id, &batch_id, &row.branch);
    finish(user_root, thread_id, &row).await?;
    Ok(ApplyOutcome::Applied {
        integration: row.branch,
        target_root: root.to_string_lossy().into_owned(),
        files,
        batch_id: Some(batch_id),
        committed: false,
        commit: None,
        commit_error: None,
        shadow: true,
    })
}
