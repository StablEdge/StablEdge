//! 影子仓库的磁盘回收（`docs/fix&optimize/存储面板链路与产物盘点-2026-10-28.md` P0 ①⑤）。
//!
//! - 快照失败（`shadow_too_large`、`git add` 超时等）时，`git add` 已经写进对象库的对象不会被任何
//!   ref 引用，以前既不回滚也不 gc，一次失败就能留下几个 GB。仓库里一个 ref 都没有（从没快照成功过）
//!   时整份删掉，下次建分支重新初始化；有 ref 时只 `prune` 掉不可达对象，已有快照和槽位工作树不动。
//! - 老版本留下的、没人引用的影子仓库不在这里自动删：启动时只统计，由用户在设置里手动清理
//!   （`shadow_orphans.rs`，2026-10-28 用户决定）。
//!
//! 删除前都确认目录形如 `.../worktrees/sandboxes/<key>/shadow.git`；日志只写大小和类别，不写用户路径。

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use super::super::ops;
use super::maintain::dir_size;
use super::shadow::{Shadow, SHADOW_DIR};
use super::SANDBOXES_DIR;

/// 几万个松散对象时 `prune` 要逐个检查，远超普通 git 命令的超时（每日回收的 `gc` 同样用它）。
const PRUNE_TIMEOUT: Duration = Duration::from_secs(300);
pub(super) const PRUNE_ARGS: [&str; 2] = ["prune", "--expire=now"];
const REFS_ARGS: [&str; 3] = ["for-each-ref", "--count=1", "--format=%(refname)"];
/// 裸仓库里登记槽位工作树的目录：有内容就说明还有工作树挂在它上面。
const LINKED_WORKTREES_DIR: &str = "worktrees";
pub(super) const HEAD_FILE: &str = "HEAD";
/// 日志里的回收类别。
const KIND_FAILED_FIRST: &str = "failed_first_snapshot";
const MAINTENANCE_TIMEOUT_ERROR: &str = "timed out";

/// 仓库里有没有任何 ref；git 出错时为 `None`（拿不准就不删）。
pub(super) async fn has_refs(git_dir: &Path) -> Option<bool> {
    let out = ops::run_raw(&REFS_ARGS, git_dir).await.ok()?;
    (out.exit_code == Some(0)).then(|| !out.stdout.trim_ascii().is_empty())
}

pub(super) fn has_linked_worktrees(git_dir: &Path) -> bool {
    std::fs::read_dir(git_dir.join(LINKED_WORKTREES_DIR))
        .map(|mut entries| entries.next().is_some())
        .unwrap_or(false)
}

/// 目录形如 `<…>/worktrees/sandboxes/<key>/shadow.git`：删除前的结构校验。
pub(super) fn in_sandboxes_layout(git_dir: &Path) -> bool {
    let name_is = |path: Option<&Path>, expected: &str| {
        path.and_then(Path::file_name)
            .is_some_and(|name| name == expected)
    };
    let sandboxes = git_dir.parent().and_then(Path::parent);
    let worktrees = sandboxes.and_then(Path::parent);
    name_is(Some(git_dir), SHADOW_DIR)
        && name_is(sandboxes, SANDBOXES_DIR)
        && name_is(worktrees, crate::state::paths::WORKTREES)
}

/// 删掉影子仓库目录；它所在的 `<key>` 目录随之变空时一并删掉。返回释放的字节数，没删成时为 `None`。
pub(super) fn remove_repo(git_dir: &Path, kind: &str) -> Option<u64> {
    if !in_sandboxes_layout(git_dir) {
        tracing::warn!(
            kind,
            "shadow repository outside sandboxes layout, not removed"
        );
        return None;
    }
    let bytes = dir_size(git_dir);
    if let Err(error) = std::fs::remove_dir_all(git_dir) {
        tracing::warn!(kind, bytes, %error, "shadow repository removal failed");
        return None;
    }
    if let Some(key_dir) = git_dir.parent() {
        // 只删空目录：槽位目录还在时 `remove_dir` 失败，正是想要的。
        let _ = std::fs::remove_dir(key_dir);
    }
    tracing::info!(kind, bytes, "shadow repository removed");
    Some(bytes)
}

/// 维护命令单独起进程而不走共享运行器：Windows 上以低于正常的优先级跑（`repack` 派生的
/// `pack-objects` 继承它），几个 GB 的仓库重打包时不和用户抢 CPU。命令都不需要输出，只看退出码。
async fn run_background(args: &[&str], git_dir: &Path) -> Result<Option<i32>, String> {
    let mut cmd = tokio::process::Command::new(crate::git_bin::git_bin());
    cmd.args(ops::with_domain_config(args))
        .current_dir(git_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    crate::process::no_window::apply_tokio_background(&mut cmd);
    let mut child = cmd.spawn().map_err(|error| error.to_string())?;
    match tokio::time::timeout(PRUNE_TIMEOUT, child.wait()).await {
        Ok(status) => status
            .map(|status| status.code())
            .map_err(|error| error.to_string()),
        // 超时：返回后 `child` 被丢弃，kill_on_drop 终止子进程。
        Err(_) => Err(MAINTENANCE_TIMEOUT_ERROR.to_string()),
    }
}

/// 在影子仓库里跑一条可能很慢的维护命令（`prune`、每日回收的 `reflog expire` / `repack`）。
/// 失败只记日志（`step` 是日志里的步骤名），返回是否成功。
pub(super) async fn maintenance(git_dir: &Path, args: &[&str], step: &str) -> bool {
    match run_background(args, git_dir).await {
        Ok(Some(0)) => true,
        Ok(code) => {
            tracing::warn!(step, ?code, "shadow maintenance failed");
            false
        }
        Err(error) => {
            tracing::warn!(step, %error, "shadow maintenance failed");
            false
        }
    }
}

async fn prune(git_dir: &Path) {
    if maintenance(git_dir, &PRUNE_ARGS, PRUNE_ARGS[0]).await {
        tracing::info!("pruned unreachable objects after failed shadow snapshot");
    }
}

/// 快照失败后回收这次写进去的对象。调用方持有对象库锁（槽位里的提交此时进不来）。
pub(super) async fn after_failed_snapshot(shadow: &Shadow) {
    let git_dir = shadow.git_dir.as_path();
    if !git_dir.is_dir() {
        return;
    }
    if !git_dir.join(HEAD_FILE).is_file() {
        // `init` 都没做完：只剩个空壳。
        remove_repo(git_dir, KIND_FAILED_FIRST);
        return;
    }
    match has_refs(git_dir).await {
        Some(false) if !has_linked_worktrees(git_dir) => {
            remove_repo(git_dir, KIND_FAILED_FIRST);
        }
        Some(_) => prune(git_dir).await,
        None => tracing::warn!("shadow refs unreadable, reclaim skipped"),
    }
}
