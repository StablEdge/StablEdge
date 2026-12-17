//! 提交与归还槽位。

use std::path::Path;
use std::sync::Arc;

use serde::Serialize;

use crate::storage::db::subagent_sandbox as store;

use super::super::{
    finish_message, hand_over_edits, ops, registry, subagent_overlay, WorktreeError,
    WorktreeFinished, WorktreeOverlay, DIFF_STAT_MAX_CHARS, ERROR_NOT_FOUND,
};
use super::integration_pending::{self, Settlement};
use super::store_retry::{branch_short, with_db_retry, STEP_SLOT_LOOKUP, STEP_SLOT_RECORD};
use super::{git, now_ms, owns, queue, set_live};

#[derive(Debug, Serialize)]
pub struct SandboxCommitted {
    pub branch: String,
    pub base: String,
    pub commits: u32,
    pub diff_stat: String,
}

#[derive(Debug, Serialize)]
pub struct SandboxReleased {
    #[serde(flatten)]
    pub finished: WorktreeFinished,
    pub slot: u32,
    /// true：槽位保留现场（held），等主 Agent 审阅；false：已回到空闲。
    pub held: bool,
}

pub(super) async fn summary(
    repo_root: &Path,
    base: &str,
    branch: &str,
) -> Result<(u32, String), WorktreeError> {
    let commits = ops::commit_count(repo_root, base, branch).await?;
    let diff_stat = if commits > 0 {
        ops::diff_stat(repo_root, base, branch)
            .await?
            .chars()
            .take(DIFF_STAT_MAX_CHARS)
            .collect()
    } else {
        String::new()
    };
    Ok((commits, diff_stat))
}

fn live_overlay(scope_id: &str) -> Result<Arc<WorktreeOverlay>, WorktreeError> {
    owns(scope_id)
        .then(|| subagent_overlay(scope_id))
        .flatten()
        .ok_or_else(|| WorktreeError::new(ERROR_NOT_FOUND, "沙箱不存在或已归还"))
}

/// 提交沙箱里的改动但保留沙箱，子代理可以接着改。
pub async fn commit(scope_id: &str, message: &str) -> Result<SandboxCommitted, WorktreeError> {
    let overlay = live_overlay(scope_id)?;
    if ops::is_dirty(&overlay.worktree_dir).await? {
        ops::commit_all(&overlay.worktree_dir, &finish_message(message)).await?;
    }
    let (commits, diff_stat) = summary(&overlay.repo_root, &overlay.base, &overlay.branch).await?;
    Ok(SandboxCommitted {
        branch: overlay.branch.clone(),
        base: overlay.base.clone(),
        commits,
        diff_stat,
    })
}

/// 槽位记为 held / 空闲，连同已提交的待解决合并一起清掉：一个 IMMEDIATE 事务，锁争用时退避重做。
/// 重试用尽时什么都没写：槽位保持 busy、调用方随后撤掉在用标记，成为可对账的孤儿
/// （`reconcile.rs` 与 [`super::maintain::reclaim_orphans`] 收回），不会只写一半。
async fn record_release(
    user_root: &Path,
    row: &store::SlotRow,
    keep: bool,
    settlement: Option<&Settlement>,
) -> Result<(), WorktreeError> {
    let now = now_ms();
    with_db_retry(user_root, STEP_SLOT_RECORD, |conn| {
        crate::storage::db::busy::with_immediate(conn, |tx| {
            if keep {
                store::mark_held(tx, &row.repo_key, row.slot, now)?;
            } else {
                store::mark_free(tx, &row.repo_key, row.slot, now)?;
            }
            if let Some(done) = settlement {
                integration_pending::clear_pending(tx, &done.row, &done.pending, now)?;
            }
            Ok(())
        })
    })
    .await
}

async fn slot_row(user_root: &Path, scope_id: &str) -> Result<store::SlotRow, WorktreeError> {
    with_db_retry(user_root, STEP_SLOT_LOOKUP, |conn| {
        store::by_scope(conn, scope_id)
    })
    .await?
    .ok_or_else(|| WorktreeError::new(ERROR_NOT_FOUND, "沙箱记录不存在"))
}

/// 提交剩余改动；不保留时游离 HEAD 并清理，没有提交的分支删掉。启动回收也走这里。
pub(super) async fn settle_slot(
    dir: &Path,
    repo_root: &Path,
    base: &str,
    branch: &str,
    keep: bool,
    message: &str,
) -> Result<(u32, String), WorktreeError> {
    git::settle_leftovers(dir, message).await?;
    let (commits, diff_stat) = summary(repo_root, base, branch).await?;
    if !keep {
        git::detach(dir).await?;
        git::clean(dir).await?;
        // 主 Agent 建的分支（`stabledge/<短 id>/<名字>`）归主 Agent 管，空的也留着。
        if commits == 0 && !super::is_named_branch(branch) {
            ops::delete_branch(repo_root, branch).await;
        }
    }
    Ok((commits, diff_stat))
}

/// 归还沙箱：先注销作用域，再提交改动。`keep=true` 保留现场转为 held；否则游离 HEAD、清理后回到空闲，
/// 没有改动时连分支一起删。git 失败时槽位保持 busy 但不再算本进程在用：池满时由排队方就地回收
/// （[`super::maintain::reclaim_orphans`]），否则等下次启动的 [`super::recover`]。
pub async fn release(
    user_root: &Path,
    scope_id: &str,
    keep: bool,
    message: &str,
) -> Result<SandboxReleased, WorktreeError> {
    let overlay = live_overlay(scope_id)?;
    registry()
        .lock()
        .expect("worktree registry poisoned")
        .remove(scope_id);
    // 作用域注销后归属链可能变了：执行封顶的短缓存立即失效。
    crate::issues::exec_cap_cache::invalidate(
        crate::issues::exec_cap_cache::INVALIDATE_SCOPE_RELEASED,
    );
    super::set_scope_root(scope_id, None);
    let thread_id = overlay.parent_thread_id.as_str();
    let dir = overlay.worktree_dir.as_path();
    let found = slot_row(user_root, scope_id).await;
    let repo_key = found
        .as_ref()
        .map(|row| row.repo_key.clone())
        .unwrap_or_default();
    let slot = integration_pending::SlotRef {
        thread_id,
        repo_key: &repo_key,
        branch: &overlay.branch,
    };
    let unresolved = integration_pending::before_release(user_root, &slot, dir).await;
    let settled = settle_slot(
        &overlay.worktree_dir,
        &overlay.repo_root,
        &overlay.base,
        &overlay.branch,
        keep,
        &finish_message(message),
    )
    .await;
    // 不再整体 keep：工作树外已写进用户磁盘的改动迁给父对话继续待审。
    hand_over_edits(user_root, scope_id, &overlay);
    let settlement = if unresolved {
        None
    } else {
        integration_pending::resolved_pending(user_root, &slot, dir).await
    };
    // 记录落定后才撤掉在用标记：两者之间若被当成孤儿回收，会把刚 held 的现场清掉。
    let recorded = async {
        let row = found?;
        let (commits, diff_stat) = settled?;
        record_release(user_root, &row, keep, settlement.as_ref()).await?;
        Ok::<_, WorktreeError>((row, commits, diff_stat))
    }
    .await;
    set_live(scope_id, false);
    let recorded = recorded.inspect_err(|error| {
        tracing::warn!(
            code = error.code,
            branch = branch_short(&overlay.branch),
            pending_resolved = settlement.is_some(),
            "sandbox release not recorded; slot left busy for reconcile"
        );
        // 槽位成了孤儿：排队方在池满时可以就地回收它。
        queue::notify().notify_waiters();
    });
    let (row, commits, diff_stat) = recorded?;
    queue::notify().notify_waiters();
    super::notify::branches_changed(thread_id);
    super::gc_policy::maybe_auto_gc(user_root);
    Ok(SandboxReleased {
        finished: WorktreeFinished {
            branch: overlay.branch.clone(),
            base: overlay.base.clone(),
            commits,
            diff_stat,
            changed: commits > 0,
        },
        slot: row.slot,
        held: keep,
    })
}
