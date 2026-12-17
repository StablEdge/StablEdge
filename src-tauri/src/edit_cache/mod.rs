//! `.cache` 改前基线域：为 agent 就地编辑提供对话级改动汇总（保留 / 撤销）。
//!
//! 设计要点（见 `docs/工程化强制性要求.md` §七 SEC1、§九 E2）：
//! - 与 git 解耦：撤销用 `.cache` 基线还原，**只回滚 agent 本对话改写的内容**，
//!   不动用户自己未提交的其它改动（git checkout 会一并丢弃，故不用）。
//! - 布局 `{user_root}/cache/edits/{thread}/{path_hash}/`，基线 / 新建标记 / 过程累计
//!   与原路径旁注的文件名见 [`constants`]。
//!
//! 写前钩子由安全网关 `/secure/file/write` 调用 [`snapshot_before_write`]，写成功后
//! 调用 [`record_write_churn_async`] 累加过程增删行；授权由 `edit` 域命令调用
//! [`grant_target_for`]。

mod batches;
mod change_cache;
mod changes;
mod constants;
mod handover;
mod order;
mod owners;
mod pending_index;
mod relocate;
mod text_stats;

pub use batches::{
    list_batches, record_batch, snapshot_for_batch, snapshot_for_batch_from, undo_batch, EditBatch,
};
/// 只给别的模块的单测造 `EditChange` 用（运行时代码只读这个字段，不用点名类型）。
#[cfg(test)]
pub use changes::EditChangeKind;
pub use changes::{
    change_diff, keep_changes, list_changes, set_baseline, undo_changes, EditChange,
    EditChangeDiff, EditUndoResponse,
};
pub use handover::hand_over_scope;
pub use owners::{find_pending_in_project, EditChangeOwner};
pub use relocate::relocate_threads;

use std::path::{Path, PathBuf};

use crate::state::paths::CACHE;
use constants::{EDITS_SUBDIR, FNV_OFFSET, FNV_PRIME};

/// 把附件路径解析为"应授权的目标"：canonicalize 后**就是该路径本身**（文件→该
/// 文件，目录→该目录）。
///
/// 刻意只授权附件本身而非其父目录（SEC5 最小授权）：避免"附件在 Desktop 就把整个
/// Desktop 授给会话"的过度授权；就地编辑该附件只需对该文件放行即可。路径必须真实
/// 存在（`canonicalize` 失败即 `Err`），避免授权幽灵路径（SEC1）。
pub fn grant_target_for(path: &str) -> Result<PathBuf, String> {
    Path::new(path)
        .canonicalize()
        .map_err(|e| format!("canonicalize failed: {e}"))
}

/// FNV-1a 64 位哈希 → 16 位十六进制串，作为副本目录名。
fn path_hash(s: &str) -> String {
    let mut hash = FNV_OFFSET;
    for byte in s.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    format!("{hash:016x}")
}

/// 计算某源文件在某 thread 下的副本目录 `{user_root}/cache/edits/{thread}/{hash}`。
///
/// 以 `canonicalize` 后的绝对路径做哈希键，保证"写前快照"与"还原"两次调用对
/// 同一文件得到同一目录。文件尚不存在时用"规范化父目录 + 文件名"，使新建前后
/// 落到同一目录；父目录也不存在才退回原始字符串。
fn cache_dir_for(user_root: &Path, thread_id: &str, source: &Path) -> PathBuf {
    user_root
        .join(CACHE)
        .join(EDITS_SUBDIR)
        .join(thread_id)
        .join(source_dir_name(source))
}

/// 只给别的模块的单测造条目用：在 `key` 的条目目录下写旁注 `origin`，返回目录。
#[cfg(test)]
pub(crate) fn seed_entry_for_test(
    user_root: &Path,
    thread_id: &str,
    key: &Path,
    origin: &Path,
) -> PathBuf {
    let dir = cache_dir_for(user_root, thread_id, key);
    std::fs::create_dir_all(&dir).unwrap();
    let origin = crate::security::path_norm::external_string(origin);
    std::fs::write(dir.join(constants::ORIGIN_FILE), origin).unwrap();
    dir
}

/// 源文件在各 thread 目录下共用的副本目录名（与 thread 无关，跨对话查找复用）。
fn source_dir_name(source: &Path) -> String {
    path_hash(&resolved_source(source).to_string_lossy())
}

/// 源文件的规范化绝对路径：存在时 `canonicalize`，不存在时用规范化父目录 + 文件名，
/// 父目录也不存在才退回原样。副本目录名与作用域交接的包含判定共用这一口径。
fn resolved_source(source: &Path) -> PathBuf {
    source
        .canonicalize()
        .or_else(|e| match (source.parent(), source.file_name()) {
            (Some(parent), Some(name)) => parent.canonicalize().map(|p| p.join(name)),
            _ => Err(e),
        })
        .unwrap_or_else(|_| source.to_path_buf())
}

/// 写前钩子：本对话首次改写 `target` 时记下基线（写前已存在）或新建标记。
///
/// best-effort：调用方应记录但不因失败而阻断写入。
pub fn snapshot_before_write(
    user_root: &Path,
    thread_id: &str,
    target: &Path,
) -> std::io::Result<()> {
    let dir = cache_dir_for(user_root, thread_id, target);
    let recorded = changes::record_baseline(&dir, target, || current_content(target));
    // 失败也按磁盘现状记一次：写了一半的条目查找时读盘自然落选，索引只会多不会少。
    pending_index::note_entry(&dir);
    recorded
}

/// 文件现在的内容；不存在时为 `None`。
fn current_content(target: &Path) -> std::io::Result<Option<Vec<u8>>> {
    target.exists().then(|| std::fs::read(target)).transpose()
}

/// [`snapshot_before_write`] 的异步调用边界：基线落盘是同步文件 IO，不能直接运行在
/// Tokio worker 上；同时保持"基线落盘后才覆盖原文件"的既有顺序。
pub async fn snapshot_before_write_async(
    user_root: &Path,
    thread_id: &str,
    target: &Path,
) -> std::io::Result<()> {
    let user_root = user_root.to_path_buf();
    let thread_id = thread_id.to_owned();
    let target = target.to_path_buf();
    tokio::task::spawn_blocking(move || snapshot_before_write(&user_root, &thread_id, &target))
        .await
        .map_err(|error| std::io::Error::other(format!("snapshot task failed: {error}")))?
}

/// 写后钩子：把一次成功写入的增删行累加进改动汇总的"过程累计"。`before` 为写前内容
/// （文件原本不存在时为空）。best-effort，与写前钩子一样不应阻断写入。
pub async fn record_write_churn_async(
    user_root: &Path,
    thread_id: &str,
    target: &Path,
    before: Vec<u8>,
    after: Vec<u8>,
) -> std::io::Result<()> {
    let dir = cache_dir_for(user_root, thread_id, target);
    tokio::task::spawn_blocking(move || changes::record_churn(&dir, &before, &after))
        .await
        .map_err(|error| std::io::Error::other(format!("churn task failed: {error}")))?
}

/// thread id 能否安全拼成缓存目录名：非空、不是 `.` / `..`、不含路径分隔符。
fn is_single_segment(thread_id: &str) -> bool {
    !thread_id.is_empty()
        && thread_id != "."
        && thread_id != ".."
        && !thread_id.contains(['/', '\\'])
}

/// 删除对话时清掉它的整个改动缓存 `{user_root}/cache/edits/{thread}/`（基线、过程累计、
/// 分支应用批次）。对话已经没了，这些快照再也撤销不到。`thread_id` 只能是单段目录名，
/// 含路径分隔符或 `.` / `..` 时拒绝，避免删到缓存目录之外；目录不存在视为已清理。
pub fn purge_thread(user_root: &Path, thread_id: &str) -> std::io::Result<()> {
    if !is_single_segment(thread_id) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("invalid thread id for edit cache purge: {thread_id:?}"),
        ));
    }
    let root = user_root.join(CACHE).join(EDITS_SUBDIR);
    match std::fs::remove_dir_all(root.join(thread_id)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => {
            pending_index::forget_thread(&root, thread_id);
            change_cache::forget_under(&root.join(thread_id));
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn purge_thread_removes_only_that_thread() {
        let tmp = std::env::temp_dir().join(format!("ec_purge_{}", path_hash("purge")));
        let _ = std::fs::remove_dir_all(&tmp);
        let edits = tmp.join(CACHE).join(EDITS_SUBDIR);
        std::fs::create_dir_all(edits.join("t1").join("abc")).unwrap();
        std::fs::create_dir_all(edits.join("t2")).unwrap();
        purge_thread(&tmp, "t1").unwrap();
        purge_thread(&tmp, "t1").unwrap();
        assert!(!edits.join("t1").exists());
        assert!(edits.join("t2").exists());
        assert!(purge_thread(&tmp, "..").is_err());
        assert!(purge_thread(&tmp, "a/b").is_err());
        assert!(purge_thread(&tmp, "").is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn path_hash_is_deterministic_and_hex() {
        let a = path_hash("/tmp/foo.txt");
        let b = path_hash("/tmp/foo.txt");
        assert_eq!(a, b);
        assert_eq!(a.len(), 16);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(path_hash("/tmp/foo.txt"), path_hash("/tmp/bar.txt"));
    }

    #[test]
    fn grant_target_resolves_existing_and_rejects_missing() {
        let dir = std::env::temp_dir().join(format!("ec_grant_{}", path_hash("g")));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("att.txt");
        std::fs::write(&f, b"x").unwrap();
        // 文件 → 授权该文件本身（canonical），不是其父目录。
        let target = grant_target_for(f.to_str().unwrap()).unwrap();
        assert_eq!(target, f.canonicalize().unwrap());
        // 不存在 → Err（不授权幽灵路径）。
        assert!(grant_target_for(dir.join("nope.txt").to_str().unwrap()).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn async_snapshot_records_baseline_once() {
        let tmp = std::env::temp_dir().join(format!("ec_test_{}", path_hash("async")));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let user_root = tmp.join("user");
        let src = tmp.join("src.txt");
        std::fs::write(&src, b"before").unwrap();

        snapshot_before_write_async(&user_root, "t1", &src)
            .await
            .unwrap();
        std::fs::write(&src, b"after").unwrap();
        snapshot_before_write_async(&user_root, "t1", &src)
            .await
            .unwrap();

        let baseline = cache_dir_for(&user_root, "t1", &src).join(constants::BASELINE_FILE);
        assert_eq!(std::fs::read(baseline).unwrap(), b"before");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
