//! 分支工作树（Git 状态栏 §4.7）：用户在分支面板点「在新工作树中打开」，为**用户自己的分支**
//! 建一份工作树，对话绑定进去后执行落在工作树里，从而同一项目的不同窗口 / 对话并行在不同分支。
//!
//! 与会话 Fork 工作树（`session.rs`）和子代理工作树的区别：
//! - 检出的是用户的分支，宿主**绝不自动提交**：关闭时有未提交改动直接拒绝，不走 `settle`；
//! - 记录放在 `<user_root>/worktrees/branches/<id>.json`，启动回收（[`super::recover_leftovers`]）
//!   只扫 `worktrees/*.json`，碰不到这里；
//! - 可以绑定多条对话：每条绑定的对话在会话登记表里指向同一份工作树，复用 Fork 工作树的
//!   执行改写（fs_guard / `rebase_into_worktree`）。解绑只是撤掉登记，目录和分支都不动。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use crate::git_status::member_scope::same_canonical_dir;

use super::ops::{self, BranchSource};
use super::session::sessions;
use super::{
    strip_root, under_root, worktrees_root, WorktreeError, WorktreeOverlay, ERROR_GIT_FAILED,
    ERROR_NOT_FOUND, ID_LEN,
};

/// 记录目录（相对 `<user_root>/worktrees`）。
const RECORDS_DIR: &str = "branches";
pub(super) const RECORD_EXT: &str = "json";

/// 关闭有未提交改动的分支工作树。
pub const ERROR_DIRTY: &str = "WORKTREE_DIRTY";
/// 分支已被别的工作树检出。
pub const ERROR_BRANCH_IN_USE: &str = "WORKTREE_BRANCH_IN_USE";

/// 一份分支工作树。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserBranchWorktree {
    pub id: String,
    /// `session_thread_id` 恒为 `None`；绑定的对话记在 `bound_threads`。
    pub overlay: WorktreeOverlay,
    #[serde(default)]
    pub bound_threads: Vec<String>,
}

type Records = Mutex<HashMap<String, UserBranchWorktree>>;

fn records() -> &'static Records {
    static RECORDS: OnceLock<Records> = OnceLock::new();
    RECORDS.get_or_init(Default::default)
}

pub(super) fn lock() -> std::sync::MutexGuard<'static, HashMap<String, UserBranchWorktree>> {
    // hydrate 在 setup 主线程上调它：锁中毒时沿用里面的数据，不连锁 panic。
    records()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(super) fn records_dir(user_root: &Path) -> PathBuf {
    worktrees_root(user_root).join(RECORDS_DIR)
}

fn record_path(user_root: &Path, id: &str) -> PathBuf {
    records_dir(user_root).join(format!("{id}.{RECORD_EXT}"))
}

pub(super) fn persist(user_root: &Path, record: &UserBranchWorktree) -> Result<(), WorktreeError> {
    let dir = records_dir(user_root);
    std::fs::create_dir_all(&dir).map_err(|e| {
        WorktreeError::new(ERROR_GIT_FAILED, format!("创建工作树记录目录失败: {e}"))
    })?;
    let text = serde_json::to_string_pretty(record)
        .map_err(|e| WorktreeError::new(ERROR_GIT_FAILED, e.to_string()))?;
    std::fs::write(record_path(user_root, &record.id), text)
        .map_err(|e| WorktreeError::new(ERROR_GIT_FAILED, format!("写入工作树记录失败: {e}")))
}

fn bound_overlay(record: &UserBranchWorktree, thread_id: &str) -> Arc<WorktreeOverlay> {
    Arc::new(WorktreeOverlay {
        session_thread_id: Some(thread_id.to_string()),
        ..record.overlay.clone()
    })
}

/// 为 `branch` 打开一份分支工作树；同一仓库同一分支已有工作树时直接复用（第二个返回值为 true）。
///
/// 调用方负责：分支名校验、远程引用存在性校验、同仓库写锁。
pub async fn open_user_branch(
    user_root: &Path,
    origin_root: &Path,
    branch: &str,
    source: BranchSource,
) -> Result<(UserBranchWorktree, bool), WorktreeError> {
    let repo_root = ops::require_toplevel(origin_root).await?;
    if source == BranchSource::Existing {
        if let Some(found) = find_by_branch(user_root, &repo_root, branch) {
            return Ok((found, true));
        }
    }
    let prefix = strip_root(
        &crate::security::path_norm::norm(origin_root),
        &crate::security::path_norm::norm(&repo_root),
    )
    .unwrap_or_default();
    let id: String = uuid::Uuid::new_v4().simple().to_string()[..ID_LEN].to_string();
    let root = worktrees_root(user_root);
    std::fs::create_dir_all(&root)
        .map_err(|e| WorktreeError::new(ERROR_GIT_FAILED, format!("创建工作树目录失败: {e}")))?;
    let worktree_dir = root.join(&id);
    ops::add_branch(&repo_root, &worktree_dir, branch, &source).await?;
    let base = ops::head(&worktree_dir).await?.unwrap_or_default();
    let record = UserBranchWorktree {
        id: id.clone(),
        overlay: WorktreeOverlay {
            parent_thread_id: String::new(),
            origin_root: origin_root.to_path_buf(),
            project_root: worktree_dir.join(&prefix),
            worktree_dir: worktree_dir.clone(),
            repo_root: repo_root.clone(),
            branch: branch.to_string(),
            base,
            session_thread_id: None,
        },
        bound_threads: Vec::new(),
    };
    if let Err(error) = persist(user_root, &record) {
        // 目录是干净的新检出，直接移除；分支（新建的也一样）留着，不替用户删。
        ops::remove(&repo_root, &worktree_dir).await;
        return Err(error);
    }
    lock().insert(id, record.clone());
    Ok((record, false))
}

fn find_by_branch(user_root: &Path, repo_root: &Path, branch: &str) -> Option<UserBranchWorktree> {
    let root = worktrees_root(user_root);
    lock()
        .values()
        .find(|r| {
            r.overlay.branch == branch
                && r.overlay.worktree_dir.starts_with(&root)
                && r.overlay.worktree_dir.is_dir()
                && same_canonical_dir(&r.overlay.repo_root, repo_root)
        })
        .cloned()
}

/// 这个账号下的分支工作树。
pub fn list_user_branches(user_root: &Path) -> Vec<UserBranchWorktree> {
    let root = worktrees_root(user_root);
    let mut list: Vec<_> = lock()
        .values()
        .filter(|r| r.overlay.worktree_dir.starts_with(&root))
        .cloned()
        .collect();
    list.sort_by(|a, b| a.overlay.branch.cmp(&b.overlay.branch));
    list
}

/// 按 id 取一份分支工作树。
pub fn user_branch(id: &str) -> Option<UserBranchWorktree> {
    lock().get(id).cloned()
}

/// `dir` 是不是某份分支工作树的目录。
fn is_user_branch_dir(dir: &Path) -> bool {
    lock().values().any(|r| r.overlay.worktree_dir == dir)
}

/// 对话当前是不是绑定在分支工作树上（而不是 Fork 工作树）。
pub fn is_user_branch_thread(thread_id: &str) -> bool {
    super::session(thread_id).is_some_and(|o| is_user_branch_dir(&o.worktree_dir))
}

/// 原项目落在 `roots` 之内的分支工作树目录（文件树 / Git 面板放行用）。
pub(super) fn roots_within(roots: &[PathBuf]) -> Vec<PathBuf> {
    lock()
        .values()
        .filter(|r| {
            roots
                .iter()
                .any(|root| under_root(&r.overlay.origin_root, root))
        })
        .map(|r| r.overlay.project_root.clone())
        .collect()
}

/// 把对话绑定到分支工作树：之后它的执行落在工作树里。对话已在任何工作树里时拒绝。
pub fn bind_thread(user_root: &Path, id: &str, thread_id: &str) -> Result<(), WorktreeError> {
    if thread_id.trim().is_empty() {
        return Err(WorktreeError::unavailable("对话 id 为空"));
    }
    if super::session(thread_id).is_some() {
        return Err(WorktreeError::unavailable("这条对话已经在工作树里，先解绑"));
    }
    let mut map = lock();
    let record = map
        .get_mut(id)
        .ok_or_else(|| WorktreeError::new(ERROR_NOT_FOUND, "分支工作树不存在或已关闭"))?;
    let mut updated = record.clone();
    updated.bound_threads.push(thread_id.to_string());
    persist(user_root, &updated)?;
    *record = updated;
    sessions()
        .lock()
        .expect("worktree sessions poisoned")
        .insert(thread_id.to_string(), bound_overlay(record, thread_id));
    Ok(())
}

/// 解绑对话；返回它原来是否绑定在分支工作树上（Fork 工作树不动，返回 false）。
pub fn unbind_thread(user_root: &Path, thread_id: &str) -> Result<bool, WorktreeError> {
    let mut map = lock();
    let Some(record) = map
        .values_mut()
        .find(|r| r.bound_threads.iter().any(|t| t == thread_id))
    else {
        return Ok(false);
    };
    let mut updated = record.clone();
    updated.bound_threads.retain(|t| t != thread_id);
    persist(user_root, &updated)?;
    *record = updated;
    sessions()
        .lock()
        .expect("worktree sessions poisoned")
        .remove(thread_id);
    Ok(true)
}

/// 关闭分支工作树：有未提交改动时拒绝（[`ERROR_DIRTY`]），否则解绑所有对话、移除目录，**分支保留**。
pub async fn close_user_branch(
    user_root: &Path,
    id: &str,
) -> Result<UserBranchWorktree, WorktreeError> {
    let record = user_branch(id)
        .ok_or_else(|| WorktreeError::new(ERROR_NOT_FOUND, "分支工作树不存在或已关闭"))?;
    let dir = &record.overlay.worktree_dir;
    if dir.is_dir() && ops::is_dirty(dir).await? {
        return Err(WorktreeError::new(
            ERROR_DIRTY,
            format!(
                "工作树（分支 {}）里有未提交的改动：先提交，或保留工作树",
                record.overlay.branch
            ),
        ));
    }
    {
        let mut sessions = sessions().lock().expect("worktree sessions poisoned");
        for thread in &record.bound_threads {
            sessions.remove(thread);
        }
    }
    lock().remove(id);
    ops::remove(&record.overlay.repo_root, dir).await;
    let _ = std::fs::remove_file(record_path(user_root, id));
    Ok(record)
}

/// 启动和切换账号时读回分支工作树与绑定（只读记录文件，不跑 git）。目录已不在的记录删除。
pub(super) fn hydrate(user_root: &Path) {
    let Ok(entries) = std::fs::read_dir(records_dir(user_root)) else {
        return;
    };
    let mut map = lock();
    let mut sessions = sessions()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some(RECORD_EXT) {
            continue;
        }
        let Some(record) = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<UserBranchWorktree>(&text).ok())
        else {
            tracing::warn!(path = %path.display(), "user branch worktree record unreadable; left on disk");
            continue;
        };
        if !record.overlay.worktree_dir.is_dir() {
            tracing::info!(id = %record.id, "user branch worktree directory gone; record removed");
            let _ = std::fs::remove_file(&path);
            continue;
        }
        for thread in &record.bound_threads {
            sessions.insert(thread.clone(), bound_overlay(&record, thread));
        }
        map.insert(record.id.clone(), record);
    }
}
