//! 工作树的磁盘记录（`<user_root>/worktrees/<id>.json`）与启动回收。
//!
//! 登记表只在进程内，记录是 Host 重启后找回工作树的唯一依据。

use std::path::{Path, PathBuf};

use super::lifecycle::settle;
use super::session::is_live_session;
use super::{WorktreeError, WorktreeOverlay, ERROR_GIT_FAILED, META_EXT, RECOVERED_MESSAGE};
use crate::state::paths::WORKTREES;

pub(super) fn worktrees_root(user_root: &Path) -> PathBuf {
    user_root.join(WORKTREES)
}

pub(super) fn meta_path(user_root: &Path, id: &str) -> PathBuf {
    worktrees_root(user_root).join(format!("{id}.{META_EXT}"))
}

pub(super) fn write_meta(
    user_root: &Path,
    id: &str,
    overlay: &WorktreeOverlay,
) -> Result<(), WorktreeError> {
    let text = serde_json::to_string_pretty(overlay)
        .map_err(|e| WorktreeError::new(ERROR_GIT_FAILED, e.to_string()))?;
    std::fs::write(meta_path(user_root, id), text)
        .map_err(|e| WorktreeError::new(ERROR_GIT_FAILED, format!("写入工作树记录失败: {e}")))
}

pub(super) fn read_records(user_root: &Path) -> Vec<(String, WorktreeOverlay)> {
    let Ok(entries) = std::fs::read_dir(worktrees_root(user_root)) else {
        return Vec::new();
    };
    let mut records = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some(META_EXT) {
            continue;
        }
        let Some(id) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        match std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<WorktreeOverlay>(&text).ok())
        {
            Some(overlay) => records.push((id, overlay)),
            None => tracing::warn!(id, "worktree record unreadable; left on disk"),
        }
    }
    records
}

/// 启动时回收上次异常退出留下的子代理工作树：改动提交到各自分支，目录移除。
/// 对话的工作树由 [`super::hydrate_sessions`] 接着用；目录已不在的才在这里清理记录。
pub async fn recover_leftovers(user_root: &Path) {
    for (id, overlay) in read_records(user_root) {
        if is_live_session(&overlay) {
            continue;
        }
        match settle(user_root, &id, &overlay, RECOVERED_MESSAGE).await {
            Ok(done) => tracing::info!(
                id,
                commits = done.commits,
                branch = %done.branch,
                "recovered leftover worktree"
            ),
            Err(error) => tracing::warn!(id, %error, "leftover worktree recovery failed"),
        }
    }
}
