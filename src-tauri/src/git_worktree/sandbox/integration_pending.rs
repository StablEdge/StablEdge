//! 集成分支上「待解决」的合并：子代理被派到集成分支时重新发起合并、把冲突标记留给它
//! （[`replay_pending`]），归还槽位时判断解没解决（[`before_release`]），解决了的在槽位记录的同一个
//! 事务里清掉（[`resolved_pending`] + [`clear_pending`]，见 `release.rs`）。

use std::path::Path;

use rusqlite::Connection;

use crate::storage::db::subagent_branch::{
    self as branches, BranchRow, PendingMerge, KIND_INTEGRATION, STATE_MERGED,
};

use super::super::ops;
use super::git;
use super::integration::{abort_merge, start_merge, PENDING_FROM_HEAD, STRATEGY_SQUASH};
use super::store_retry::{with_db_retry, STEP_PENDING_READ};

/// 归还中的槽位：属于哪个对话、哪个仓库、检出着哪条分支。
pub(super) struct SlotRef<'a> {
    pub thread_id: &'a str,
    pub repo_key: &'a str,
    pub branch: &'a str,
}

async fn integration_row(user_root: &Path, slot: &SlotRef<'_>) -> Option<BranchRow> {
    let (thread_id, repo_key) = (slot.thread_id, slot.repo_key);
    with_db_retry(user_root, STEP_PENDING_READ, |conn| {
        branches::get_integration(conn, thread_id, repo_key)
    })
    .await
    .map_err(|error| tracing::warn!(code = error.code, "integration pending not read"))
    .ok()
    .flatten()
    .filter(|row| row.branch == slot.branch)
}

/// 子代理被派到有待解决合并的集成分支：重新发起这次合并，冲突标记留给它。返回来源与冲突文件。
pub(super) async fn replay_pending(
    dir: &Path,
    row: &BranchRow,
) -> Result<Option<(String, Vec<String>)>, super::super::WorktreeError> {
    let Some(pending) = row
        .pending
        .as_ref()
        .filter(|_| row.kind == KIND_INTEGRATION)
    else {
        return Ok(None);
    };
    let files = start_merge(dir, pending, false).await?;
    Ok(Some((pending.name.clone(), files)))
}

/// 集成分支的槽位归还前：冲突文件里还有冲突标记就中止合并、保留待解决；都改完了就替子代理
/// 暂存并提交这次合并（解决结果与 HEAD 相同时工作区是干净的，不提交 MERGE_HEAD 会一直留着）。
/// 返回是否还在待解决。
pub(super) async fn before_release(user_root: &Path, slot: &SlotRef<'_>, dir: &Path) -> bool {
    let Some(row) = integration_row(user_root, slot).await else {
        return false;
    };
    if row.pending.is_none() {
        return false;
    }
    let unresolved = match git::unmerged_files(dir).await {
        Ok(files) => !git::files_with_markers(dir, &files).await.is_empty(),
        Err(_) => true,
    };
    if unresolved {
        if let Err(error) = abort_merge(dir).await {
            tracing::warn!(%error, "unresolved integration merge not aborted");
        }
        return true;
    }
    let committed = async {
        ops::run_as_agent(&["add", "-A"], dir).await?;
        ops::run_as_agent(&["commit", "--no-verify", "--no-edit"], dir).await
    };
    if let Err(error) = committed.await {
        tracing::warn!(%error, "resolved integration merge not committed");
    }
    false
}

/// 已经提交进集成分支、要在槽位记录落定时一并清掉的待解决合并。
pub(super) struct Settlement {
    pub row: BranchRow,
    pub pending: PendingMerge,
}

/// 集成分支的槽位归还前（合并已提交、记录还没写）：待解决的合并是否已经进了 HEAD。
pub(super) async fn resolved_pending(
    user_root: &Path,
    slot: &SlotRef<'_>,
    dir: &Path,
) -> Option<Settlement> {
    let row = integration_row(user_root, slot).await?;
    let pending = row.pending.clone()?;
    let resolved = pending.strategy == STRATEGY_SQUASH
        || git::is_ancestor(dir, &pending.rev, "HEAD")
            .await
            .unwrap_or(false);
    resolved.then_some(Settlement { row, pending })
}

/// 清掉集成分支 `row` 的待解决、把来源分支标为已合并。放在调用方的事务里：与槽位记录一起成败。
pub(super) fn clear_pending(
    conn: &Connection,
    row: &BranchRow,
    pending: &PendingMerge,
    now: i64,
) -> rusqlite::Result<()> {
    branches::set_pending(conn, row.key(), None, now)?;
    if pending.name != PENDING_FROM_HEAD {
        let task = branches::BranchKey {
            name: &pending.name,
            ..row.key()
        };
        branches::set_state(conn, task, STATE_MERGED, now)?;
    }
    Ok(())
}
