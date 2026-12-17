//! 工作树的创建与结束：从 HEAD（或父对话的工作树）切出分支、落盘记录；结束时提交改动、
//! 移除目录，没有改动时连分支一起删。子代理与会话工作树共用这条链路。

use std::path::Path;
use std::sync::Arc;

use super::ops;
use super::records::{meta_path, worktrees_root, write_meta};
use super::{
    registry, strip_root, WorktreeCreated, WorktreeError, WorktreeFinished, WorktreeOverlay,
    BRANCH_PREFIX, DIFF_STAT_MAX_CHARS, ERROR_GIT_FAILED, ERROR_NOT_FOUND,
    FINISH_MESSAGE_MAX_CHARS, ID_LEN, RECOVERED_MESSAGE, SCOPE_PREFIX, THREAD_TAG_LEN,
};

pub(super) fn thread_tag(thread_id: &str) -> String {
    let tag: String = thread_id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(THREAD_TAG_LEN)
        .collect();
    if tag.is_empty() {
        "thread".to_string()
    } else {
        tag.to_ascii_lowercase()
    }
}

/// 为 `parent_thread_id` 绑定的项目根建一份工作树并登记作用域。
pub async fn create(
    user_root: &Path,
    parent_thread_id: &str,
    origin_root: &Path,
) -> Result<WorktreeCreated, WorktreeError> {
    let (id, overlay, dirty) = build(user_root, parent_thread_id, origin_root, None, None).await?;
    let scope_id = format!("{SCOPE_PREFIX}{id}");
    let created = WorktreeCreated {
        scope_id: scope_id.clone(),
        branch: overlay.branch.clone(),
        base: overlay.base.clone(),
        dirty,
    };
    registry()
        .lock()
        .expect("worktree registry poisoned")
        .insert(scope_id, Arc::new(overlay));
    Ok(created)
}

pub(super) fn overlay_id(overlay: &WorktreeOverlay) -> String {
    overlay
        .worktree_dir
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub(super) fn finish_message(message: &str) -> String {
    let message: String = message.chars().take(FINISH_MESSAGE_MAX_CHARS).collect();
    if message.trim().is_empty() {
        RECOVERED_MESSAGE.to_string()
    } else {
        message
    }
}

pub(super) async fn build(
    user_root: &Path,
    owner_thread_id: &str,
    origin_root: &Path,
    session_thread_id: Option<String>,
    from: Option<&WorktreeOverlay>,
) -> Result<(String, WorktreeOverlay, bool), WorktreeError> {
    let repo_root = ops::require_toplevel(origin_root).await?;
    let (base, dirty) = match from {
        Some(parent) => {
            if ops::is_dirty(&parent.worktree_dir).await? {
                return Err(WorktreeError::unavailable(format!(
                    "父对话的工作树（分支 {}）里有未提交的改动：先让 Agent 提交，或结束父对话的工作树后再分叉",
                    parent.branch
                )));
            }
            let head = ops::head(&parent.worktree_dir)
                .await?
                .ok_or_else(|| WorktreeError::unavailable("父对话的工作树没有可用的提交"))?;
            (head, false)
        }
        None => {
            let head = ops::head(&repo_root)
                .await?
                .ok_or_else(|| WorktreeError::unavailable("仓库还没有任何提交"))?;
            if ops::has_unmerged(&repo_root).await? {
                return Err(WorktreeError::unavailable("仓库有未解决的合并冲突"));
            }
            (head, ops::is_dirty(origin_root).await?)
        }
    };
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
    let branch = format!("{BRANCH_PREFIX}{}-{id}", thread_tag(owner_thread_id));
    ops::add(&repo_root, &branch, &worktree_dir, &base).await?;

    let overlay = WorktreeOverlay {
        parent_thread_id: owner_thread_id.to_string(),
        origin_root: origin_root.to_path_buf(),
        project_root: worktree_dir.join(&prefix),
        worktree_dir,
        repo_root,
        branch,
        base,
        session_thread_id,
    };
    if let Err(error) = write_meta(user_root, &id, &overlay) {
        let _ = settle(user_root, &id, &overlay, RECOVERED_MESSAGE).await;
        return Err(error);
    }
    Ok((id, overlay, dirty))
}

/// 结束一份工作树：提交改动、移除目录；没有改动时连分支一起删。
///
/// 先注销作用域再动磁盘，之后子代理的任何路径请求都不会再落进这份工作树。
pub async fn finish(
    user_root: &Path,
    scope_id: &str,
    message: &str,
) -> Result<WorktreeFinished, WorktreeError> {
    let overlay = registry()
        .lock()
        .expect("worktree registry poisoned")
        .remove(scope_id)
        .ok_or_else(|| WorktreeError::new(ERROR_NOT_FOUND, "工作树不存在或已结束"))?;
    // 作用域注销后归属链可能变了：执行封顶的短缓存立即失效。
    crate::issues::exec_cap_cache::invalidate(
        crate::issues::exec_cap_cache::INVALIDATE_SCOPE_RELEASED,
    );
    let id = scope_id.trim_start_matches(SCOPE_PREFIX);
    settle(user_root, id, &overlay, &finish_message(message)).await
}

/// 作用域结束时交接它的「本对话改动」：工作树外已落盘的迁给父对话，工作树里的只在分支上、
/// 丢弃（进父工作区时 `integration_apply` 会自己登记）。见 [`crate::edit_cache::hand_over_scope`]。
pub(super) fn hand_over_edits(user_root: &Path, scope_id: &str, overlay: &WorktreeOverlay) {
    let handed = crate::edit_cache::hand_over_scope(
        user_root,
        scope_id,
        &overlay.parent_thread_id,
        &overlay.worktree_dir,
    );
    if handed.moved > 0 || handed.skipped > 0 {
        tracing::info!(
            moved = handed.moved,
            kept_parent = handed.kept_parent,
            inside_worktree = handed.inside_worktree,
            skipped = handed.skipped,
            "scope edits handed over to parent thread"
        );
    }
}

pub(super) async fn settle(
    user_root: &Path,
    id: &str,
    overlay: &WorktreeOverlay,
    message: &str,
) -> Result<WorktreeFinished, WorktreeError> {
    let dir = &overlay.worktree_dir;
    if dir.is_dir() && ops::is_dirty(dir).await? {
        ops::commit_all(dir, message).await?;
    }
    let commits = ops::commit_count(&overlay.repo_root, &overlay.base, &overlay.branch).await?;
    let diff_stat = if commits > 0 {
        ops::diff_stat(&overlay.repo_root, &overlay.base, &overlay.branch)
            .await?
            .chars()
            .take(DIFF_STAT_MAX_CHARS)
            .collect()
    } else {
        String::new()
    };
    // 先交接再移除目录：判定「在不在工作树里」要对工作树路径做 canonicalize。
    hand_over_edits(user_root, &format!("{SCOPE_PREFIX}{id}"), overlay);
    ops::remove(&overlay.repo_root, dir).await;
    if commits == 0 {
        ops::delete_branch(&overlay.repo_root, &overlay.branch).await;
    }
    let _ = std::fs::remove_file(meta_path(user_root, id));
    Ok(WorktreeFinished {
        branch: overlay.branch.clone(),
        base: overlay.base.clone(),
        commits,
        diff_stat,
        changed: commits > 0,
    })
}
