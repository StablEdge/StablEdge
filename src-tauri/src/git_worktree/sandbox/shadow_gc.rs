//! 影子仓库的回收（0.4.5 §十 S1）：分支删光后快照另起根提交（`shadow_chain.rs`），
//! 旧链只剩 reflog 引用；这里清掉 reflog 再 `repack -a -d` + `prune --expire=now`，旧快照的对象才真正离开磁盘。
//! 不用 `git gc`：它会顺带跑 `git worktree prune`，把槽位工作树的登记（`worktrees/<n>`）当失效项删掉，
//! 槽位与无主判定（`shadow_orphans.rs` 看有没有挂着的工作树）都依赖这份登记，只能由槽位管理自己清。
//! 回收后影子仓库仍超过设置里的提醒阈值（[`super::gc_policy::SandboxGcPolicy::shadow_warn_gb`]）时
//! 记一条警告，提示用户合并或删除分支；分支一概不自动删。
//!
//! 什么时候跑：手动（保存回收设置、网关 `/secure/sandbox/gc`，即 [`super::gc`]）对全部影子仓库跑，和以前一样；
//! 启动与切换账号时不跑；每日自动回收（归还槽位后，按 `shadow_gc_schedule.rs` 的落盘时间节流）只回收
//! 上次回收以来另起过根、留下旧链标记的仓库（[`Scope::Abandoned`]），没有旧链的仓库不 `repack` / `prune`。
//!
//! 有子代理正在用槽位（busy）的仓库这次跳过：它在终端里跑的 git 不经对象库锁，刚写进去、
//! 还没进索引的对象可能被 `--prune=now` 删掉。这个仓库的快照链锁正被占着（正在拍快照、建分支）时也跳过，
//! 不等它：回收可能要跑很久，等锁或长时间占锁都会拖住用户的操作；下一次回收再处理。
//!
//! 锁：池锁按仓库逐个拿（判 busy、拿链锁与对象库锁、跑完这个仓库就放），不再整轮占着；
//! 单个仓库重打包期间仍要占着池锁：放开的话新分配的槽位（分配与准备都不拿对象库锁）里子代理的终端 git
//! 会和 `repack -a -d` / `prune --expire=now` 并发写对象库，可能丢对象。

use std::path::Path;

use crate::storage::db::subagent_sandbox::{self as store, STATE_BUSY};

use super::super::ops;
use super::maintain::dir_size;
use super::shadow::SHADOW_DIR;
use super::shadow_reclaim::{in_sandboxes_layout, maintenance, PRUNE_ARGS};
use super::{pool_lock, sandboxes_root, shadow_chain, with_db};

const REFLOG_EXPIRE_ARGS: [&str; 4] = ["reflog", "expire", "--expire=now", "--all"];
/// 只重打包可达对象（含各工作树的 HEAD 与索引），不可达的旧链随旧包一起删掉。
const REPACK_ARGS: [&str; 4] = ["repack", "-a", "-d", "-q"];

/// 这一轮回收哪些影子仓库。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Scope {
    /// 手动回收：全部。
    All,
    /// 每日自动回收：只回收留下了旧链标记的（[`shadow_chain::has_abandoned`]）。
    Abandoned,
}

/// 一轮回收的结果（进日志、测试用）。
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct ShadowGc {
    pub collected: u32,
    pub skipped_busy: u32,
    /// 快照链锁被占着、这次跳过的仓库数。
    pub skipped_locked: u32,
    /// 没有旧链、这次不 `repack` / `prune` 的仓库数（只有 [`Scope::Abandoned`] 会跳过）。
    pub skipped_clean: u32,
    /// 回收后仍超过提醒阈值的仓库数。
    pub over_warn: u32,
}

enum Outcome {
    Collected,
    Failed,
    Clean,
    Busy,
    Locked,
}

/// 手动回收：逐个回收全部影子仓库。调用方不能持有 `pool_lock`（这里按仓库逐个拿）。
pub(super) async fn collect(user_root: &Path, warn_bytes: Option<u64>) -> ShadowGc {
    collect_in(user_root, warn_bytes, Scope::All).await
}

/// 每日自动回收（调用方已按落盘时间节流）：按当前设置的提醒阈值，只回收留下旧链的仓库。
pub(super) async fn collect_auto(user_root: &Path) -> ShadowGc {
    let warn_bytes = super::gc_policy::load(user_root).shadow_warn_bytes();
    collect_in(user_root, warn_bytes, Scope::Abandoned).await
}

pub(super) async fn collect_in(
    user_root: &Path,
    warn_bytes: Option<u64>,
    scope: Scope,
) -> ShadowGc {
    let mut done = ShadowGc::default();
    let Ok(entries) = std::fs::read_dir(sandboxes_root(user_root)) else {
        return done;
    };
    for entry in entries.flatten() {
        let git_dir = entry.path().join(SHADOW_DIR);
        if !git_dir.is_dir() || !in_sandboxes_layout(&git_dir) {
            continue;
        }
        let key = entry.file_name().to_string_lossy().into_owned();
        match collect_one(user_root, &key, &git_dir, scope).await {
            Outcome::Collected => done.collected += 1,
            Outcome::Failed => {}
            Outcome::Clean => done.skipped_clean += 1,
            Outcome::Busy => {
                done.skipped_busy += 1;
                continue;
            }
            Outcome::Locked => {
                done.skipped_locked += 1;
                continue;
            }
        }
        let bytes = dir_size(&git_dir);
        if warn_bytes.is_some_and(|limit| bytes > limit) {
            done.over_warn += 1;
            tracing::warn!(
                bytes,
                limit = ?warn_bytes,
                "shadow repository over warning size: merge or delete its subagent branches"
            );
        }
    }
    tracing::info!(
        ?scope,
        collected = done.collected,
        skipped_busy = done.skipped_busy,
        skipped_locked = done.skipped_locked,
        skipped_clean = done.skipped_clean,
        over_warn = done.over_warn,
        "shadow repository gc"
    );
    done
}

/// 和分配槽位互斥（池锁，这期间这个仓库不会有槽位变成 busy），和快照、建分支互斥（这个仓库的快照链锁），
/// 和槽位里的提交、合并互斥（对象库锁）。链锁被占着时不等。
async fn collect_one(user_root: &Path, key: &str, git_dir: &Path, scope: Scope) -> Outcome {
    let wanted = || scope == Scope::All || shadow_chain::has_abandoned(git_dir);
    // 先不拿锁看一眼标记：没有旧链的仓库连池锁都不碰。
    if !wanted() {
        return Outcome::Clean;
    }
    let _pool = pool_lock().lock().await;
    match with_db(user_root, |conn| store::list_repo(conn, key)) {
        Ok(rows) if rows.iter().all(|row| row.state != STATE_BUSY) => {}
        Ok(_) => return Outcome::Busy,
        Err(error) => {
            tracing::warn!(%error, "shadow gc skipped");
            return Outcome::Busy;
        }
    }
    let Ok(_chain) = shadow_chain::lock(key).try_lock_owned() else {
        return Outcome::Locked;
    };
    // 标记只在链锁里写、删：拿到锁后再看一次（并发的另一轮回收可能刚处理完）。
    if !wanted() {
        return Outcome::Clean;
    }
    let _objects = ops::object_write_lock().lock().await;
    let ok = maintenance(git_dir, &REFLOG_EXPIRE_ARGS, REFLOG_EXPIRE_ARGS[0]).await
        && maintenance(git_dir, &REPACK_ARGS, REPACK_ARGS[0]).await
        && maintenance(git_dir, &PRUNE_ARGS, PRUNE_ARGS[0]).await;
    if !ok {
        return Outcome::Failed;
    }
    shadow_chain::clear_abandoned(git_dir);
    Outcome::Collected
}
