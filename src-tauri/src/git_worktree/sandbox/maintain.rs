//! 启动回收、磁盘回收与查询。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::storage::db::subagent_sandbox::{
    self as store, SlotRow, STATE_BUSY, STATE_FREE, STATE_HELD,
};

use super::super::{ops, WorktreeError};
use super::gc_policy::{self, SandboxGcPolicy};
use super::release::settle_slot;
pub(super) use super::shadow_gc_schedule::gc_at;
use super::{
    now_ms, owns, pool_lock, queue, repo_key, shadow, slot_dir, with_db, POOL_SIZE,
    RECOVERED_MESSAGE,
};

#[derive(Debug, Serialize)]
pub struct SlotView {
    pub slot: u32,
    pub state: String,
    /// 被查询的对话自己占着它。
    pub mine: bool,
    /// 只对自己的槽位给出分支名。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    pub last_used_at_ms: i64,
}

#[derive(Debug, Serialize)]
pub struct SandboxList {
    pub pool_size: u32,
    pub slots: Vec<SlotView>,
    pub queued: usize,
}

#[derive(Debug, Default, Serialize, specta::Type)]
pub struct SandboxGc {
    pub removed: u32,
}

/// 对话所在仓库的槽位概况。
pub async fn list(
    user_root: &Path,
    thread_id: &str,
    origin_root: &Path,
) -> Result<SandboxList, WorktreeError> {
    let key = match shadow::locate(user_root, origin_root).await? {
        Some(shadow) => shadow.key,
        None => repo_key(
            &ops::toplevel(origin_root)
                .await?
                .ok_or_else(|| WorktreeError::unavailable("项目不是 git 仓库"))?,
        ),
    };
    let rows = with_db(user_root, |conn| store::list_repo(conn, &key))?;
    let slots = rows
        .into_iter()
        .map(|row| {
            let mine = row.thread_id.as_deref() == Some(thread_id);
            SlotView {
                slot: row.slot,
                state: row.state,
                mine,
                branch: row.branch.filter(|_| mine),
                last_used_at_ms: row.last_used_at_ms,
            }
        })
        .collect();
    Ok(SandboxList {
        pool_size: POOL_SIZE,
        slots,
        queued: queue::waiting(&key),
    })
}

async fn recover_slot(user_root: &Path, row: &SlotRow) -> Result<(), WorktreeError> {
    let dir = slot_dir(user_root, &row.repo_key, row.slot);
    let repo_root = PathBuf::from(&row.repo_root);
    // 上次异常退出 / 归还失败：作用域没走 release，它的「本对话改动」在这里交给父对话，否则成了没人认领的孤儿。
    if let (Some(scope_id), Some(thread_id)) = (row.scope_id.as_deref(), row.thread_id.as_deref()) {
        crate::edit_cache::hand_over_scope(user_root, scope_id, thread_id, &dir);
    }
    if !dir.is_dir() {
        if repo_root.is_dir() {
            ops::remove(&repo_root, &dir).await;
        }
        return with_db(user_root, |conn| {
            store::delete(conn, &row.repo_key, row.slot)
        });
    }
    match (row.base.as_deref(), row.branch.as_deref()) {
        (Some(base), Some(branch)) => {
            let (commits, _) =
                settle_slot(&dir, &repo_root, base, branch, false, RECOVERED_MESSAGE).await?;
            tracing::info!(slot = row.slot, commits, branch, "recovered sandbox slot");
        }
        _ => {
            super::git::settle_leftovers(&dir, RECOVERED_MESSAGE).await?;
            super::git::detach(&dir).await?;
            super::git::clean(&dir).await?;
        }
    }
    with_db(user_root, |conn| {
        store::mark_free(conn, &row.repo_key, row.slot, now_ms())
    })
}

/// 回收 busy 但本进程没人在用的槽位（上次异常退出，或这次归还时 git 失败）。调用方持有 `pool_lock`。
/// 返回是否有槽位回到空闲。
pub(super) async fn reclaim_orphans(user_root: &Path, rows: &[SlotRow]) -> bool {
    let mut reclaimed = false;
    for row in rows.iter().filter(|row| row.state == STATE_BUSY) {
        if row.scope_id.as_deref().is_some_and(owns) {
            continue;
        }
        match recover_slot(user_root, row).await {
            Ok(()) => reclaimed = true,
            Err(error) => tracing::warn!(slot = row.slot, %error, "sandbox slot recovery failed"),
        }
    }
    reclaimed
}

/// 启动（和切换账号）时回收上次异常退出时还在用的槽位：改动提交到各自分支，槽位回到空闲；然后按
/// [`gc_slots_at`] 回收槽位，不跑影子仓库回收（见 `shadow_gc_schedule.rs`）。本进程正在用的槽位跳过。
pub async fn recover(user_root: &Path) {
    {
        let _guard = pool_lock().lock().await;
        let rows = match with_db(user_root, store::list_all) {
            Ok(rows) => rows,
            Err(error) => {
                tracing::warn!(%error, "sandbox recovery skipped");
                return;
            }
        };
        reclaim_orphans(user_root, &rows).await;
    }
    let purged = super::branches::purge_orphans(user_root).await;
    if purged > 0 {
        tracing::info!(purged, "purged branches of deleted conversations");
    }
    gc_policy::mark_gc_ran();
    match gc_slots_at(user_root, now_ms(), &gc_policy::load(user_root)).await {
        Ok(done) if done.removed > 0 => tracing::info!(removed = done.removed, "sandbox gc"),
        Ok(_) => {}
        Err(error) => tracing::warn!(%error, "sandbox gc failed"),
    }
    // 无主影子仓库只统计不删：由用户在设置里手动清理（`shadow_orphans.rs`）。
    super::shadow_orphans::report_on_startup(user_root).await;
}

async fn remove_slot(
    user_root: &Path,
    row: &SlotRow,
    repo_exists: bool,
) -> Result<(), WorktreeError> {
    let dir = slot_dir(user_root, &row.repo_key, row.slot);
    if repo_exists {
        ops::remove(Path::new(&row.repo_root), &dir).await;
    } else if dir.exists() {
        if let Err(error) = std::fs::remove_dir_all(&dir) {
            tracing::warn!(%error, "sandbox directory removal failed");
        }
    }
    with_db(user_root, |conn| {
        store::delete(conn, &row.repo_key, row.slot)
    })
}

/// 磁盘回收：仓库已不存在的槽位全部删掉；仓库按设置的天数（[`SandboxGcPolicy::idle_days`]）没用过时
/// 删掉它的空闲槽位；设了磁盘上限时从最久没用的空闲槽位删起；目录已丢失的空闲槽位只删记录。
/// 占用中（busy / held）的槽位不动。手动入口：然后回收全部影子仓库（[`gc_at`]）。
pub async fn gc(user_root: &Path) -> Result<SandboxGc, WorktreeError> {
    gc_at(user_root, now_ms(), &gc_policy::load(user_root)).await
}

#[derive(Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SandboxUsage {
    /// 沙箱目录占用的磁盘字节数（含被忽略的依赖与编译产物）。
    pub bytes: u64,
    pub slots: u32,
    pub busy: u32,
    pub held: u32,
    pub repos: u32,
    pub pool_size: u32,
}

pub(super) fn dir_size(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            // 不跟符号链接：依赖目录里常见指回仓库外的链接。
            Ok(kind) if kind.is_dir() => dir_size(&entry.path()),
            Ok(kind) if kind.is_file() => entry.metadata().map_or(0, |m| m.len()),
            _ => 0,
        })
        .sum()
}

/// 设置页的沙箱占用：槽位数、状态与磁盘占用。
pub async fn usage(user_root: &Path) -> Result<SandboxUsage, WorktreeError> {
    let rows = with_db(user_root, store::list_all)?;
    let root = super::sandboxes_root(user_root);
    let bytes = tokio::task::spawn_blocking(move || dir_size(&root))
        .await
        .unwrap_or_default();
    let count = |state: &str| rows.iter().filter(|row| row.state == state).count() as u32;
    let mut repos: Vec<&str> = rows.iter().map(|row| row.repo_key.as_str()).collect();
    repos.dedup();
    Ok(SandboxUsage {
        bytes,
        slots: rows.len() as u32,
        busy: count(STATE_BUSY),
        held: count(STATE_HELD),
        repos: repos.len() as u32,
        pool_size: POOL_SIZE,
    })
}

/// 「清空沙箱缓存」：删掉所有空闲槽位的目录（连同依赖与编译缓存）。busy / held 的不动。
pub async fn clear_free(user_root: &Path) -> Result<SandboxGc, WorktreeError> {
    let _guard = pool_lock().lock().await;
    let rows = with_db(user_root, store::list_all)?;
    let mut done = SandboxGc::default();
    for row in rows.iter().filter(|row| row.state == STATE_FREE) {
        if row.scope_id.as_deref().is_some_and(owns) {
            continue;
        }
        let repo_exists = Path::new(&row.repo_root).is_dir();
        remove_slot(user_root, row, repo_exists).await?;
        done.removed += 1;
    }
    Ok(done)
}

/// 槽位部分的磁盘回收（规则见 [`gc`]），不碰影子仓库。
pub(super) async fn gc_slots_at(
    user_root: &Path,
    now: i64,
    policy: &SandboxGcPolicy,
) -> Result<SandboxGc, WorktreeError> {
    let _guard = pool_lock().lock().await;
    let rows = with_db(user_root, store::list_all)?;
    let mut repos: BTreeMap<&str, Vec<&SlotRow>> = BTreeMap::new();
    for row in &rows {
        repos.entry(row.repo_key.as_str()).or_default().push(row);
    }
    let idle_before = policy.idle_before(now);
    let mut done = SandboxGc::default();
    for slots in repos.values() {
        let repo_root = Path::new(&slots[0].repo_root);
        // 影子仓库本身总在：看它对应的项目目录还在不在。
        let repo_exists = repo_root.is_dir()
            && (!shadow::is_shadow(repo_root)
                || shadow::project_of(repo_root)
                    .await
                    .is_some_and(|project| project.is_dir()));
        let idle = slots.iter().all(|row| row.last_used_at_ms < idle_before);
        for row in slots {
            let in_use = row.scope_id.as_deref().is_some_and(owns);
            let dir_missing = !slot_dir(user_root, &row.repo_key, row.slot).is_dir();
            let reclaim = if !repo_exists {
                !in_use
            } else {
                row.state == STATE_FREE && (idle || dir_missing)
            };
            if reclaim {
                remove_slot(user_root, row, repo_exists).await?;
                done.removed += 1;
            }
        }
    }
    if let Some(cap) = policy.max_repo_bytes() {
        done.removed += enforce_cap(user_root, cap).await?;
    }
    Ok(done)
}

/// 每个项目的槽位目录加起来超过 `cap` 时，从最久没用的空闲槽位删起。调用方持有 `pool_lock`。
pub(super) async fn enforce_cap(user_root: &Path, cap: u64) -> Result<u32, WorktreeError> {
    let rows = with_db(user_root, store::list_all)?;
    let mut repos: BTreeMap<&str, Vec<&SlotRow>> = BTreeMap::new();
    for row in &rows {
        repos.entry(row.repo_key.as_str()).or_default().push(row);
    }
    let mut removed = 0;
    for slots in repos.values() {
        let sized: Vec<(usize, u64, i64, bool)> = slots
            .iter()
            .enumerate()
            .map(|(index, row)| {
                let bytes = dir_size(&slot_dir(user_root, &row.repo_key, row.slot));
                let free = row.state == STATE_FREE && !row.scope_id.as_deref().is_some_and(owns);
                (index, bytes, row.last_used_at_ms, free)
            })
            .collect();
        for index in gc_policy::over_cap_victims(&sized, cap) {
            let row = slots[index];
            remove_slot(user_root, row, Path::new(&row.repo_root).is_dir()).await?;
            removed += 1;
        }
    }
    Ok(removed)
}
