//! 影子仓库快照链：什么时候把新快照接在上一次后面，什么时候另起一个根提交（0.4.5 §十 S1）。
//!
//! 合并依赖快照之间的祖先关系：应用前要把当前快照合进集成分支（`shadow_flow::apply`），
//! 任务分支与集成分支都是从某次快照切出的，没有共同祖先就合不进去。所以只要仓库里还有分支
//! （[`BRANCH_REF_PREFIX`] 下的任何 ref：任务分支、集成分支、老调用一次一条的分支，含 held 槽位检出的），
//! 新快照就以上一次快照为父；一条分支都没有时拍无父的根提交，旧链只剩 [`SNAPSHOT_REF`] 的历史引用，
//! 换成根提交后变成不可达，由每日回收（`shadow_gc.rs`）清掉。
//!
//! 并发：链锁按影子仓库（`repo_key`）分开，不同项目互不等待。凡是「拍快照、再让分支指向它」的路径都在
//! 同一段 [`lock`] 临界区里拍快照并落 ref：`branch_create`（`shadow_flow::create`）、老调用切新分支
//! （`pool::claim` 持 `pool_lock` 时拍，见 `fresh_shadow_base`）。所以刚拍的快照在被分支引用之前，
//! 不会被另一次根快照顶掉，也不会被每日回收删掉。只拍快照不建分支的（应用前、第一次分配槽位）
//! 也取这把锁。每日回收用 `try_lock`：拿不到就跳过这个仓库，下次再处理（`shadow_gc.rs`）。
//! 加锁顺序：`pool_lock` → [`lock`] → `object_write_lock`。
//!
//! 上一次快照还挂着历史、这次必须另起根时（[`link`]），在影子仓库里留 [`ABANDONED_CHAIN_MARKER`]：
//! 每日自动回收只给有它的仓库 `repack` / `prune`，回收成功后删掉。写、删都在这个仓库的 [`lock`] 里，
//! 所以不会把回收期间新留下的标记删掉。上一次快照本身就是根、内容变了又换成新根时不留标记：
//! 那时还不知道内容变没变，按「没有旧链」处理，只会少回收一次快照里变了的文件，留到下次另起根或手动回收。
//!
//! [`SNAPSHOT_REF`]: super::shadow::SNAPSHOT_REF

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use super::super::ops;

/// 这个前缀下有 ref，就说明还有分支要和之后的快照合并。
pub(super) const BRANCH_REF_PREFIX: &str = "refs/heads/";
const REF_FORMAT: &str = "--format=%(refname)";
/// 提交的第一个父提交。
const FIRST_PARENT_SUFFIX: &str = "^";
/// 影子仓库里这个文件在：上次回收以来快照另起过根，旧链可能已不可达。内容为空。
pub(super) const ABANDONED_CHAIN_MARKER: &str = "stabledge-abandoned-chain";

/// 新快照怎么接：`parent` 为新提交的父；`may_reuse` 为内容没变时能否沿用上一次的提交。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Link {
    pub parent: Option<String>,
    pub may_reuse: bool,
}

pub(super) type ChainLock = Arc<tokio::sync::Mutex<()>>;

/// 影子仓库 `repo_key` 的快照链锁：见模块说明。表里每个项目一项，不回收（项目数很少）。
pub(super) fn lock(repo_key: &str) -> ChainLock {
    static LOCKS: OnceLock<Mutex<HashMap<String, ChainLock>>> = OnceLock::new();
    let mut locks = LOCKS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    locks.entry(repo_key.to_string()).or_default().clone()
}

/// 仓库里有没有分支。git 出错时按「有」处理：宁可多留一段链，也不能让分支和快照断开。
pub(super) async fn has_active_refs(git_dir: &Path) -> bool {
    let args = ["for-each-ref", "--count=1", REF_FORMAT, BRANCH_REF_PREFIX];
    match ops::run_raw(&args, git_dir).await {
        Ok(out) if out.exit_code == Some(0) => !out.stdout.trim_ascii().is_empty(),
        _ => true,
    }
}

/// `rev` 有没有父提交；拿不准时为 `None`。
async fn has_parent(git_dir: &Path, rev: &str) -> Option<bool> {
    let spec = format!("{rev}{FIRST_PARENT_SUFFIX}");
    let out = ops::run_raw(&["rev-parse", "--verify", "--quiet", &spec], git_dir)
        .await
        .ok()?;
    Some(out.exit_code == Some(0))
}

/// 写失败只记日志：每日回收会跳过这个仓库，旧链留到下一次另起根或手动回收（只少删、不误删）。
fn mark_abandoned(git_dir: &Path) {
    if let Err(error) = std::fs::write(git_dir.join(ABANDONED_CHAIN_MARKER), b"") {
        tracing::warn!(%error, "shadow abandoned-chain marker not written");
    }
}

pub(super) fn has_abandoned(git_dir: &Path) -> bool {
    git_dir.join(ABANDONED_CHAIN_MARKER).is_file()
}

/// 回收成功后调用。调用方持有 [`lock`]。
pub(super) fn clear_abandoned(git_dir: &Path) {
    match std::fs::remove_file(git_dir.join(ABANDONED_CHAIN_MARKER)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            tracing::warn!(%error, "shadow abandoned-chain marker not removed");
        }
        _ => {}
    }
}

/// 按仓库现状决定新快照怎么接在 `previous`（上一次快照）后面。调用方持有 [`lock`]。
/// 没有分支、上一次快照又还挂着历史时，内容没变也要换成根提交，旧链才能被回收；
/// 这时在拍快照（更新快照 ref）之前留下旧链标记。
pub(super) async fn link(git_dir: &Path, previous: Option<&str>) -> Link {
    let Some(previous) = previous else {
        return Link {
            parent: None,
            may_reuse: false,
        };
    };
    if has_active_refs(git_dir).await {
        return Link {
            parent: Some(previous.to_string()),
            may_reuse: true,
        };
    }
    let chained = has_parent(git_dir, previous).await == Some(true);
    if chained {
        mark_abandoned(git_dir);
    }
    Link {
        parent: None,
        may_reuse: !chained,
    }
}
