//! 子代理沙箱池：`isolated=true` 的 operator 在复用的工作树槽位里改。
//!
//! 每个仓库最多 [`POOL_SIZE`] 个槽位，目录 `<user_root>/worktrees/sandboxes/<repo_key>/<slot>/`，
//! 记录在 `user.db` 的 `subagent_sandbox`（[`crate::storage::db::subagent_sandbox`]）。
//! 槽位不随任务销毁：分配时从 `base` 切新分支，只替换被 git 跟踪的文件，被忽略的依赖与
//! 编译产物留给下一个子代理；归还时提交改动、游离 HEAD、`git clean -fd`。池满时排队（`queue.rs`）。
//!
//! 作用域沿用 [`super`] 的登记表与 `worktree-<id>` 作用域 id，路径改写、终端 cwd、路径守卫都不用改。
//! 非 git 项目走影子仓库（`shadow.rs`）：槽位是它的工作树，记录里的 `repo_root` 指向 `shadow.git`。
//! 设计见 `docs/mode/子代理状态与组合方案.md` §2.4.1、§2.4.5。

mod apply;
mod apply_batch;
mod apply_commit;
#[cfg(test)]
mod apply_commit_tests;
mod apply_scope;
#[cfg(test)]
mod branch_hint_tests;
mod branch_lookup;
#[cfg(test)]
mod branch_tests;
mod branches;
mod codes;
mod diff;
mod gc_policy;
mod git;
mod integration;
mod integration_pending;
#[cfg(test)]
mod longpath_tests;
mod maintain;
mod notify;
mod pool;
mod prepare;
mod queue;
mod reconcile;
#[cfg(test)]
mod reconcile_tests;
mod release;
#[cfg(test)]
mod release_tests;
pub mod repo_scope;
#[cfg(test)]
mod repo_scope_tests;
mod shadow;
mod shadow_chain;
#[cfg(test)]
mod shadow_chain_race_tests;
#[cfg(test)]
mod shadow_chain_tests;
mod shadow_flow;
mod shadow_gc;
#[cfg(test)]
mod shadow_gc_auto_tests;
mod shadow_gc_schedule;
mod shadow_orphans;
#[cfg(test)]
mod shadow_orphans_tests;
mod shadow_reclaim;
#[cfg(test)]
mod shadow_reclaim_tests;
mod shadow_rules;
mod shadow_size;
#[cfg(test)]
mod shadow_size_tests;
#[cfg(test)]
mod shadow_tests;
mod store_retry;
#[cfg(test)]
mod stress_tests;
#[cfg(test)]
mod tests;

// 对外只给带作用域校验的入口：对话换项目后不能把集成分支写回旧项目（`apply_scope.rs`）。
#[cfg(test)]
use apply::apply;
pub use apply::{ApplyOptions, ApplyOutcome};
pub use apply_scope::apply_in_scope;
pub use branches::{
    create as branch_create, delete as branch_delete, purge_orphans, BranchCreated, BranchDeleted,
    BranchList,
};
pub use diff::{branch_diff, BranchDiff};
pub use gc_policy::{load as gc_policy_load, save as gc_policy_save, SandboxGcPolicy};
pub use gc_policy::{MAX_IDLE_DAYS, MAX_REPO_GB, MIN_IDLE_DAYS, MIN_REPO_GB};
pub use integration::BranchMergeOutcome;
pub use maintain::{clear_free, gc, list, usage, SandboxGc, SandboxList, SandboxUsage};
pub use notify::on_ok as notify_branches_on_ok;
/// 只给 codegen 登记类型用。
#[cfg(feature = "codegen")]
pub use notify::SandboxBranchesChangedPayload;
#[cfg(test)]
pub use pool::acquire;
pub use pool::{acquire_scoped, dequeue, AcquireOutcome};
// 这三个入口先对账集成分支的待解决合并（`reconcile.rs`），再走原逻辑。
pub use reconcile::{branch_list, branch_merge, recover};
pub use release::{commit, release, SandboxCommitted, SandboxReleased};
pub use shadow_orphans::{
    clean as shadow_orphans_clean, scan as shadow_orphans_scan, ShadowOrphans, ShadowOrphansCleaned,
};
#[cfg(test)]
use shadow_rules::MAX_FILE_BYTES;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use sha2::{Digest, Sha256};

use super::{worktrees_root, WorktreeError};

/// 每个仓库的槽位上限，全应用（所有窗口、所有对话）共用。单个对话的子代理并发上限另算
/// （sidecar `SUBAGENT_MAX_PARALLEL_CALLS`），比它大：多个对话同时派可写子代理时不必互相排队（2026-10-26）。
pub const POOL_SIZE: u32 = 12;
pub const ERROR_STORE_FAILED: &str = "SANDBOX_STORE_FAILED";
// 下面这些原样交给主 Agent（方案 §3.1 的组合约束错误码），小写。
pub const ERROR_BRANCH_EXISTS: &str = "branch_exists";
pub const ERROR_UNKNOWN_BRANCH: &str = "unknown_branch";
pub const ERROR_BRANCH_BUSY: &str = "branch_busy";
/// 集成分支上还有没解决的合并冲突。
pub const ERROR_INTEGRATION_PENDING: &str = "integration_pending";
/// 合并 / 应用要用的槽位在等待时间内没空出来。
pub const ERROR_POOL_FULL: &str = "sandbox_pool_full";
/// 同一主仓库的两个检出（工作树）共用一条集成分支：任务分支的起点目录与它不同时不能合进去。
pub const ERROR_INTEGRATION_BASE_MISMATCH: &str = "integration_base_mismatch";
/// 按仓库定位的沙箱里，子代理写了执行根目录里所选仓库之外的路径。
pub const ERROR_REPO_SCOPE: &str = "sandbox_repo_scope";
/// `integration_apply(commit=true)` 提交失败：已写入的文件与暂存区已回滚到应用前，集成分支仍待应用。
pub const ERROR_APPLY_COMMIT_ROLLED_BACK: &str = "apply_commit_rolled_back";
/// 提交失败且回滚也失败：写入的文件留在工作区，改为登记进「本对话改动」，用户可按批次撤销。
pub const ERROR_APPLY_ROLLBACK_FAILED: &str = "apply_rollback_failed";
const SANDBOXES_DIR: &str = "sandboxes";
const REPO_KEY_LEN: usize = 16;
const RECOVERED_MESSAGE: &str = "stabledge: 回收中断的子代理沙箱";

fn sandboxes_root(user_root: &Path) -> PathBuf {
    worktrees_root(user_root).join(SANDBOXES_DIR)
}

fn slot_dir(user_root: &Path, repo_key: &str, slot: u32) -> PathBuf {
    sandboxes_root(user_root)
        .join(repo_key)
        .join(slot.to_string())
}

/// 仓库根的稳定短键：同一仓库的不同窗口、不同工作区成员共用一个池。
fn repo_key(repo_root: &Path) -> String {
    let normalized = crate::security::path_norm::norm(repo_root)
        .to_string_lossy()
        .into_owned();
    let normalized = if cfg!(windows) {
        normalized.to_lowercase()
    } else {
        normalized
    };
    format!("{:x}", Sha256::digest(normalized.as_bytes()))[..REPO_KEY_LEN].to_string()
}

/// 主 Agent 用 `branch_create` 建的分支（`stabledge/<短 id>/<名字>`），而不是老调用一次一条的分支。
fn is_named_branch(branch: &str) -> bool {
    branch
        .strip_prefix(super::BRANCH_PREFIX)
        .is_some_and(|rest| rest.contains('/'))
}

/// 删除对话 / 工作区之后：后台删掉这些对话的分支与集成分支、归还槽位（git 操作较慢，不阻塞删除）。
pub fn spawn_purge(user_root: PathBuf) {
    tokio::spawn(async move {
        let purged = purge_orphans(&user_root).await;
        if purged > 0 {
            tracing::info!(purged, "sandbox branches of deleted threads removed");
        }
    });
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

/// 连接借自 user.db 连接池：沙箱记录在子代理排队、归还、对账时高频读写，逐次新开库在大库上
/// 每次要等数秒（12-09 Internal 卡死排查）。闭包只读写 `subagent_sandbox`，不改连接状态。
#[track_caller]
fn with_db<T>(
    user_root: &Path,
    f: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Result<T, WorktreeError> {
    crate::storage::db::user_db_pool::with_user_db_as(
        user_root,
        |conn: &mut Connection| {
            f(conn).map_err(|e| {
                WorktreeError::new(ERROR_STORE_FAILED, format!("沙箱记录读写失败: {e}"))
            })
        },
        |e| WorktreeError::new(ERROR_STORE_FAILED, format!("打开 user.db 失败: {e}")),
    )
}

/// 本进程里正在用的沙箱作用域（从标记 busy 到归还结束）。启动回收跳过它们。
fn live() -> &'static Mutex<HashSet<String>> {
    static LIVE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    LIVE.get_or_init(Default::default)
}

fn set_live(scope_id: &str, on: bool) {
    let mut live = live().lock().expect("sandbox live set poisoned");
    if on {
        live.insert(scope_id.to_string());
    } else {
        live.remove(scope_id);
    }
}

/// 这个作用域 id 是不是沙箱槽位（而不是一次性的隔离工作树）。
pub fn owns(scope_id: &str) -> bool {
    live()
        .lock()
        .expect("sandbox live set poisoned")
        .contains(scope_id)
}

/// 按仓库定位的沙箱（比对话执行根目录小）：作用域 id → 执行根目录。
fn scope_roots() -> &'static Mutex<HashMap<String, PathBuf>> {
    static ROOTS: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();
    ROOTS.get_or_init(Default::default)
}

fn set_scope_root(scope_id: &str, root: Option<PathBuf>) {
    let mut roots = scope_roots().lock().expect("sandbox scope roots poisoned");
    match root {
        Some(root) => roots.insert(scope_id.to_string(), root),
        None => roots.remove(scope_id),
    };
}

/// 子代理写不写得进 `resolved`：沙箱只映射所选仓库，执行根目录里这个仓库之外的路径（其它仓库）
/// 只读。拒绝时返回给子代理的说明；不是这类沙箱、或路径不在执行根目录里时为 `None`。
pub fn write_denial(scope_id: &str, resolved: &Path) -> Option<String> {
    let scope_root = scope_roots()
        .lock()
        .expect("sandbox scope roots poisoned")
        .get(scope_id)
        .cloned()?;
    let overlay = super::subagent_overlay(scope_id)?;
    super::strip_root(resolved, &scope_root)?;
    if super::strip_root(resolved, &overlay.project_root).is_some() {
        return None;
    }
    Some(format!(
        "{ERROR_REPO_SCOPE}: 这个沙箱只能改仓库 {}，{} 在它之外，只读。\
         需要改别的仓库时在汇报里写明，由主 Agent 另派 repo=… 的子代理",
        overlay.origin_root.display(),
        resolved.display()
    ))
}

/// 分配与回收互斥：挑槽位、标记 busy 必须原子，否则两个子代理会抢到同一个目录。
fn pool_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(Default::default)
}
