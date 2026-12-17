//! 分配槽位：挑空闲槽位或新建、池满排队；主 Agent 建的分支优先派回它 held 的原槽位。

use std::path::Path;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::storage::db::subagent_branch::INTEGRATION_NAME;
use crate::storage::db::subagent_sandbox::{
    self as store, SlotRow, STATE_BUSY, STATE_FREE, STATE_HELD,
};

use super::super::{ops, strip_root, WorktreeError, BRANCH_PREFIX, ID_LEN, SCOPE_PREFIX};
pub use super::prepare::SandboxAcquired;
use super::prepare::{prepare, Claimed, Origin, Target};
use super::repo_scope::Resolved;
use super::shadow::Shadow;
use super::{
    branch_lookup, maintain, now_ms, pool_lock, queue, repo_key, set_live, shadow, shadow_chain,
    with_db, ERROR_BRANCH_BUSY, POOL_SIZE,
};

#[derive(Debug, Serialize)]
pub struct SandboxQueued {
    /// 下次轮询带上它，保住排队位置。
    pub ticket: String,
    /// 从 1 开始。
    pub position: usize,
    pub busy: usize,
    pub held: usize,
    pub pool_size: u32,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum AcquireOutcome {
    Acquired(SandboxAcquired),
    Queued(SandboxQueued),
}

/// 执行根目录所在的仓库。非 git 项目取它的影子仓库：`fresh_base` 时（老调用切新分支）分支的起点
/// 在 [`claim`] 里重拍（[`fresh_shadow_base`]），这里先拍一次只为把索引读热；否则沿用最近一次快照
/// （主 Agent 建的分支有自己的起点）。
pub(super) async fn inspect(
    user_root: &Path,
    origin_root: &Path,
    fresh_base: bool,
) -> Result<Origin, WorktreeError> {
    if let Some(shadow) = shadow::locate(user_root, origin_root).await? {
        let base = if fresh_base {
            shadow::snapshot(&shadow, None).await?.commit
        } else {
            shadow::base(&shadow).await?
        };
        return Ok(Origin {
            origin_root: origin_root.to_path_buf(),
            repo_root: shadow.git_dir.clone(),
            repo_key: shadow.key.clone(),
            prefix: Default::default(),
            base,
            dirty: false,
            scope_root: None,
            fresh_shadow: fresh_base.then_some(shadow),
        });
    }
    let top = ops::toplevel(origin_root)
        .await?
        .ok_or_else(|| WorktreeError::unavailable("项目不是 git 仓库"))?;
    let repo_root = ops::main_root(origin_root)
        .await?
        .unwrap_or_else(|| top.clone());
    let base = ops::head(origin_root)
        .await?
        .ok_or_else(|| WorktreeError::unavailable("仓库还没有任何提交"))?;
    if ops::has_unmerged(origin_root).await? {
        return Err(WorktreeError::unavailable("仓库有未解决的合并冲突"));
    }
    let prefix = strip_root(
        &crate::security::path_norm::norm(origin_root),
        &crate::security::path_norm::norm(&top),
    )
    .unwrap_or_default();
    Ok(Origin {
        origin_root: origin_root.to_path_buf(),
        repo_key: repo_key(&repo_root),
        dirty: ops::is_dirty(origin_root).await?,
        repo_root,
        prefix,
        base,
        scope_root: None,
        fresh_shadow: None,
    })
}

/// 老调用在影子仓库里切新分支：在同一段快照链临界区里拍快照并落 ref（`shadow_chain.rs`），
/// 快照被分支引用之前不会被别的根快照顶掉，也不会被每日回收删掉。调用方持有 `pool_lock`。
async fn fresh_shadow_base(shadow: &Shadow, branch: &str) -> Result<String, WorktreeError> {
    let _chain = shadow_chain::lock(&shadow.key).lock_owned().await;
    let commit = shadow::snapshot_in_chain(shadow, None).await?.commit;
    ops::run_ok(&["branch", "-f", branch, &commit], &shadow.git_dir).await?;
    Ok(commit)
}

pub(super) enum Claim {
    Slot(Claimed),
    Queued(SandboxQueued),
}

/// 优先最近用过的空闲槽位（依赖与编译缓存最新）；没有就新建，满了返回 `None`。
fn pick(rows: &[SlotRow]) -> Option<(Option<&SlotRow>, u32)> {
    let free = rows
        .iter()
        .filter(|row| row.state == STATE_FREE)
        .max_by_key(|row| row.last_used_at_ms);
    if let Some(row) = free {
        return Some((Some(row), row.slot));
    }
    (0..POOL_SIZE)
        .find(|slot| rows.iter().all(|row| row.slot != *slot))
        .map(|slot| (None, slot))
}

/// 同一分支同一时间只能有一个可写子代理；它 held 的槽位派回去（返工、续聊不用重新准备环境）。
fn branch_slot<'a>(
    rows: &'a [SlotRow],
    branch: &BranchRowRef<'_>,
) -> Result<Option<&'a SlotRow>, WorktreeError> {
    let mine = rows
        .iter()
        .find(|row| row.branch.as_deref() == Some(branch.full) && row.state != STATE_FREE);
    match mine {
        Some(row) if row.state == STATE_BUSY => Err(WorktreeError::new(
            ERROR_BRANCH_BUSY,
            format!(
                "分支 `{}` 上已有一个可写子代理在改，等它结束再派",
                branch.name
            ),
        )),
        Some(row) if row.thread_id.as_deref() == Some(branch.thread_id) => Ok(Some(row)),
        _ => Ok(None),
    }
}

struct BranchRowRef<'a> {
    thread_id: &'a str,
    name: &'a str,
    full: &'a str,
}

pub(super) async fn claim(
    user_root: &Path,
    origin: &Origin,
    thread_id: &str,
    target: &Target,
    ticket: &str,
) -> Result<Claim, WorktreeError> {
    let _guard = pool_lock().lock().await;
    let ahead = queue::ahead(&origin.repo_key, ticket);
    let mut rows = with_db(user_root, |conn| store::list_repo(conn, &origin.repo_key))?;
    let id: String = uuid::Uuid::new_v4().simple().to_string()[..ID_LEN].to_string();
    let branch = match target {
        Target::Fresh => format!(
            "{BRANCH_PREFIX}{}-{id}",
            super::super::thread_tag(thread_id)
        ),
        Target::Branch(row) => row.branch.clone(),
    };
    let held = match target {
        Target::Branch(row) => branch_slot(
            &rows,
            &BranchRowRef {
                thread_id,
                name: &row.name,
                full: &row.branch,
            },
        )?
        .cloned(),
        Target::Fresh => None,
    };
    // 池满时先收回归还失败留下的孤儿槽位，免得池子在本次运行里越用越小。
    if held.is_none()
        && ahead == 0
        && pick(&rows).is_none()
        && maintain::reclaim_orphans(user_root, &rows).await
    {
        rows = with_db(user_root, |conn| store::list_repo(conn, &origin.repo_key))?;
    }
    let picked = match &held {
        Some(row) => Some((Some(row), row.slot)),
        None if ahead == 0 => pick(&rows),
        None => None,
    };
    let Some((existing, slot)) = picked else {
        queue::join(&origin.repo_key, ticket);
        let count = |state: &str| rows.iter().filter(|row| row.state == state).count();
        return Ok(Claim::Queued(SandboxQueued {
            ticket: ticket.to_string(),
            position: ahead + 1,
            busy: count(STATE_BUSY),
            held: count(STATE_HELD),
            pool_size: POOL_SIZE,
        }));
    };
    let fresh_shadow = match target {
        Target::Fresh => origin.fresh_shadow.as_ref(),
        Target::Branch(_) => None,
    };
    let base = match (target, fresh_shadow) {
        (Target::Branch(row), _) => row.base_commit.clone(),
        (Target::Fresh, Some(shadow)) => fresh_shadow_base(shadow, &branch).await?,
        (Target::Fresh, None) => origin.base.clone(),
    };
    let now = now_ms();
    let scope_id = format!("{SCOPE_PREFIX}{id}");
    let row = SlotRow {
        repo_key: origin.repo_key.clone(),
        slot,
        repo_root: origin.repo_root.to_string_lossy().into_owned(),
        state: STATE_BUSY.to_string(),
        thread_id: Some(thread_id.to_string()),
        scope_id: Some(scope_id.clone()),
        branch: Some(branch),
        base: Some(base),
        dep_state: existing.map(|r| r.dep_state.clone()).unwrap_or_default(),
        created_at_ms: existing.map_or(now, |r| r.created_at_ms),
        last_used_at_ms: now,
    };
    if let Err(error) = with_db(user_root, |conn| store::upsert(conn, &row)) {
        if let Some(shadow) = fresh_shadow {
            ops::delete_branch(&shadow.git_dir, row.branch.as_deref().unwrap_or_default()).await;
        }
        return Err(error);
    }
    set_live(&scope_id, true);
    queue::leave(ticket);
    Ok(Claim::Slot(Claimed {
        row,
        fresh: existing.is_none(),
        reused: held.is_some(),
    }))
}

/// 为 `thread_id` 分配一个槽位并检出分支，登记作用域。`branch` 为空时切一条新分支（老调用）。
/// 池满时最多等 `wait`，仍没有就返回排队位置；排队方带着 `ticket` 再来即保住位置。
pub async fn acquire(
    user_root: &Path,
    thread_id: &str,
    origin_root: &Path,
    branch: Option<&str>,
    ticket: Option<String>,
    wait: Duration,
) -> Result<AcquireOutcome, WorktreeError> {
    let resolved = Resolved {
        origin_root: origin_root.to_path_buf(),
        scope_root: None,
    };
    acquire_scoped(user_root, thread_id, &resolved, branch, ticket, wait).await
}

/// 同 [`acquire`]，起点目录已经按 `repo` 解析过（[`super::repo_scope::resolve`]）。
pub async fn acquire_scoped(
    user_root: &Path,
    thread_id: &str,
    resolved: &Resolved,
    branch: Option<&str>,
    ticket: Option<String>,
    wait: Duration,
) -> Result<AcquireOutcome, WorktreeError> {
    let branch = branch.map(str::trim).filter(|b| !b.is_empty());
    // 归还时记录没写上的集成分支槽位一直是 busy：先对账，否则这里会一直返回 `branch_busy`。
    if branch == Some(INTEGRATION_NAME) {
        super::reconcile::reconcile(user_root, Some(thread_id)).await;
    }
    let mut origin = inspect(user_root, &resolved.origin_root, branch.is_none()).await?;
    origin.scope_root = resolved.scope_root.clone();
    let target = match branch {
        Some(name) => branch_lookup::slot_target(user_root, thread_id, &origin, name)?,
        None => Target::Fresh,
    };
    let ticket = ticket
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(queue::new_ticket);
    let deadline = Instant::now() + wait.min(queue::MAX_WAIT);
    loop {
        // 先拿到唤醒凭据再抢位：抢位失败到开始等待之间的释放也不会漏掉。
        let notified = queue::notify().notified();
        match claim(user_root, &origin, thread_id, &target, &ticket).await? {
            Claim::Slot(claimed) => {
                return prepare(user_root, &origin, thread_id, &target, claimed)
                    .await
                    .map(AcquireOutcome::Acquired);
            }
            Claim::Queued(queued) => {
                let now = Instant::now();
                if now >= deadline {
                    return Ok(AcquireOutcome::Queued(queued));
                }
                let _ = tokio::time::timeout((deadline - now).min(queue::RECHECK), notified).await;
            }
        }
    }
}

/// 不再等了（子代理被取消）：让出排队位置。
pub fn dequeue(ticket: &str) {
    queue::leave(ticket);
}
