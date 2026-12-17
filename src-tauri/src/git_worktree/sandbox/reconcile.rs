//! 集成分支的待解决合并与槽位对账：git 上合并已经完成、记录没跟上时（归还槽位写记录撞上
//! `database is locked` 重试用尽），把记录拉回与 git 一致。
//!
//! 条件都满足才动，不满足的原样保留：
//! - 待解决合并的来源（`pending_rev`）已是集成分支 tip 的祖先 → 清掉待解决、来源分支记为已合并；
//! - 检出集成分支的 busy 槽位不在本进程的在用集合里（[`super::owns`]，即没有活跃的子代理运行）
//!   → 按孤儿回收为空闲（[`super::maintain::reclaim_orphans`]：提交残留、游离 HEAD）。
//!
//! 有子代理正在这条集成分支上跑时整行跳过：它归还时自己收尾（`release.rs`）。squash 合并不留来源历史，
//! 祖先判断不成立，不在对账范围内。启动（和切换账号）时对全部对话跑一次，`branch_list` /
//! `branch_merge` 入口对本对话惰性跑一次。

use std::path::Path;

use crate::storage::db::subagent_branch::{self as branches, BranchRow};
use crate::storage::db::subagent_sandbox::{self as slots, STATE_BUSY};

use super::super::WorktreeError;
use super::integration::BranchMergeOutcome;
use super::integration_pending::clear_pending;
use super::store_retry::{branch_short, with_db_retry, STEP_RECONCILE};
use super::{git, maintain, now_ms, owns, pool_lock, queue, BranchList};

/// 一次对账的结果，进 info 日志。
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Reconciled {
    pub pending_cleared: u32,
    pub slots_freed: u32,
    /// 有子代理正在跑而跳过的集成分支。
    pub skipped_active: u32,
    /// 清掉了哪些来源（分支短名）。
    pub cleared: Vec<String>,
}

impl Reconciled {
    /// 什么都没改（只跳过了在跑的）：不记日志，入口惰性对账不刷屏。
    fn is_empty(&self) -> bool {
        self.pending_cleared == 0 && self.slots_freed == 0
    }
}

async fn pending_rows(
    user_root: &Path,
    thread_id: Option<&str>,
) -> Result<Vec<BranchRow>, WorktreeError> {
    with_db_retry(user_root, STEP_RECONCILE, |conn| match thread_id {
        Some(thread) => Ok(branches::integrations(conn, thread)?
            .into_iter()
            .filter(|row| row.pending.is_some())
            .collect()),
        None => branches::pending_integrations(conn),
    })
    .await
}

/// 对账一条集成分支。调用方持有 `pool_lock`。
async fn reconcile_row(user_root: &Path, row: &BranchRow, done: &mut Reconciled) {
    let Some(pending) = row.pending.clone() else {
        return;
    };
    let busy = match with_db_retry(user_root, STEP_RECONCILE, |conn| {
        slots::list_repo(conn, &row.repo_key)
    })
    .await
    {
        Ok(rows) => rows
            .into_iter()
            .filter(|slot| slot.branch.as_deref() == Some(row.branch.as_str()))
            .filter(|slot| slot.state == STATE_BUSY)
            .collect::<Vec<_>>(),
        Err(error) => {
            tracing::warn!(
                code = error.code,
                branch = branch_short(&row.branch),
                "reconcile skipped"
            );
            return;
        }
    };
    if busy
        .iter()
        .any(|slot| slot.scope_id.as_deref().is_some_and(owns))
    {
        done.skipped_active += 1;
        return;
    }
    let merged = git::is_ancestor(Path::new(&row.repo_root), &pending.rev, &row.branch)
        .await
        .unwrap_or(false);
    if merged {
        let now = now_ms();
        let cleared = with_db_retry(user_root, STEP_RECONCILE, |conn| {
            crate::storage::db::busy::with_immediate(conn, |tx| {
                clear_pending(tx, row, &pending, now)
            })
        })
        .await;
        match cleared {
            Ok(()) => {
                done.pending_cleared += 1;
                done.cleared.push(pending.name.clone());
            }
            Err(error) => tracing::warn!(
                code = error.code,
                branch = branch_short(&row.branch),
                "pending merge not reconciled"
            ),
        }
    }
    // 没有子代理在跑的 busy 槽位是归还时记录没写上的孤儿：与待解决清没清无关，都回到空闲，
    // 否则再派子代理到集成分支会一直 `branch_busy`（待解决还在时，下一个子代理会重新发起合并）。
    if !busy.is_empty() && maintain::reclaim_orphans(user_root, &busy).await {
        done.slots_freed += busy.len() as u32;
        queue::notify().notify_waiters();
    }
}

/// 对账 `thread_id` 的集成分支；`None` 时对全部对话。
pub(super) async fn reconcile(user_root: &Path, thread_id: Option<&str>) -> Reconciled {
    let mut done = Reconciled::default();
    let rows = match pending_rows(user_root, thread_id).await {
        Ok(rows) => rows,
        Err(error) => {
            tracing::warn!(code = error.code, "integration reconcile skipped");
            return done;
        }
    };
    if rows.is_empty() {
        return done;
    }
    {
        let _guard = pool_lock().lock().await;
        for row in &rows {
            reconcile_row(user_root, row, &mut done).await;
        }
    }
    if !done.is_empty() {
        tracing::info!(
            pending_cleared = done.pending_cleared,
            slots_freed = done.slots_freed,
            skipped_active = done.skipped_active,
            cleared = ?done.cleared,
            "integration pending reconciled"
        );
    }
    if done.pending_cleared > 0 {
        if let Some(thread) = thread_id {
            super::notify::branches_changed(thread);
        }
    }
    done
}

/// 启动（和切换账号）回收：先按原逻辑回收槽位与磁盘，再对账全部集成分支。
pub async fn recover(user_root: &Path) {
    maintain::recover(user_root).await;
    reconcile(user_root, None).await;
}

/// `branch_list`：先对本对话惰性对账一次。
pub async fn branch_list(user_root: &Path, thread_id: &str) -> Result<BranchList, WorktreeError> {
    reconcile(user_root, Some(thread_id)).await;
    super::branches::list(user_root, thread_id).await
}

/// `branch_merge`：先对本对话惰性对账一次，免得已经合完的冲突一直挡着下一次合并。
pub async fn branch_merge(
    user_root: &Path,
    thread_id: &str,
    origin_root: Option<&Path>,
    name: &str,
    strategy: &str,
) -> Result<BranchMergeOutcome, WorktreeError> {
    reconcile(user_root, Some(thread_id)).await;
    super::integration::merge(user_root, thread_id, origin_root, name, strategy).await
}
