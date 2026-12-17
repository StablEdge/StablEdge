//! 分支工作树的域入口（状态栏 §4.7.3）：打开 / 列出 / 关闭，以及对话绑定 / 解绑。
//!
//! 目录管理、记录落盘、会话登记都在 [`crate::git_worktree`]；这里负责边界校验、分支名校验、
//! 同仓库写锁、运行保护和错误码映射。宿主绝不自动提交到用户分支。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::member_scope::path_is_inside;
use crate::git_worktree::{self, BranchSource, UserBranchWorktree, WorktreeError};

use super::activity::{ensure_confirmed, ensure_thread_idle, Gate};
use super::auth_env::RepoCtx;
use super::branch::is_dirty;
use super::switch::{validate_branch_name, verify_ref};
use super::sync_constants as sc;
use super::{codes, repo_lock, resolve_git_root};

/// `git_worktree_open_branch` 请求。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OpenBranchWorktreeRequest {
    /// 本地分支名（新建 / 跟踪时为新分支名）。
    pub branch: String,
    /// 从当前 HEAD 新建分支。
    pub create: bool,
    /// 从远程分支新建同名跟踪分支，如 `origin/release-1.2`。
    pub track: Option<String>,
}

/// 工作树类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GitWorktreeKind {
    /// 用户分支的工作树（本方案新增，可关闭，绝不自动提交）。
    UserBranch,
    /// 会话 Fork 出的对话工作树（StablEdge 自建分支，由对话的「结束工作树」收尾）。
    Fork,
}

/// 一份工作树。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitWorktreeInfo {
    pub id: String,
    pub kind: GitWorktreeKind,
    pub branch: String,
    /// 工作树里与原项目根对应的目录（文件树 / 状态栏跟到这里）。
    pub dir: String,
    /// 原项目根。
    pub origin_root: String,
    /// 绑定在这里的对话。
    pub bound_threads: Vec<String>,
    /// 有未提交改动（含未跟踪文件）。
    pub dirty: bool,
}

/// `git_worktree_open_branch` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OpenBranchWorktreeResponse {
    pub worktree: GitWorktreeInfo,
    /// 复用了已有的分支工作树（没有新建目录）。
    pub reused: bool,
}

/// `git_worktree_list` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitWorktreeListResponse {
    pub worktrees: Vec<GitWorktreeInfo>,
}

fn map_worktree(error: WorktreeError) -> GitStatusError {
    let code = match error.code {
        git_worktree::ERROR_DIRTY => codes::WORKTREE_DIRTY,
        git_worktree::ERROR_BRANCH_IN_USE => codes::BRANCH_IN_USE,
        git_worktree::ERROR_NOT_FOUND => codes::WORKTREE_NOT_FOUND,
        _ => codes::WORKTREE_FAILED,
    };
    GitStatusError::new(code, error.message)
}

fn overlaps(a: &Path, b: &Path) -> bool {
    path_is_inside(a, b) || path_is_inside(b, a)
}

/// 工作树必须属于本窗口请求的项目，避免拿 id 操作别的项目的工作树。
fn owned_record(id: &str, root: &Path) -> Result<UserBranchWorktree, GitStatusError> {
    let record = git_worktree::user_branch(id).ok_or_else(|| {
        GitStatusError::new(codes::WORKTREE_NOT_FOUND, "分支工作树不存在或已关闭".into())
    })?;
    if !overlaps(&record.overlay.origin_root, root) {
        return Err(GitStatusError::new(
            crate::git_status::codes::PATH_NOT_ALLOWED,
            format!("工作树 {id} 不属于 {}", root.display()),
        ));
    }
    Ok(record)
}

async fn dir_dirty(dir: &Path) -> bool {
    let Ok(ctx) = RepoCtx::open(dir) else {
        return false;
    };
    match is_dirty(&ctx).await {
        Ok(dirty) => dirty,
        Err(e) => {
            tracing::warn!(target: "git_ops", dir = %dir.display(), "检查工作树改动失败: {}", e.message);
            false
        }
    }
}

async fn user_info(record: &UserBranchWorktree, check_dirty: bool) -> GitWorktreeInfo {
    let o = &record.overlay;
    GitWorktreeInfo {
        id: record.id.clone(),
        kind: GitWorktreeKind::UserBranch,
        branch: o.branch.clone(),
        dir: o.project_root.to_string_lossy().into_owned(),
        origin_root: o.origin_root.to_string_lossy().into_owned(),
        bound_threads: record.bound_threads.clone(),
        dirty: check_dirty && dir_dirty(&o.worktree_dir).await,
    }
}

/// 为分支打开工作树（已有则复用）。
pub async fn open_branch(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    user_root: &Path,
    request: &OpenBranchWorktreeRequest,
) -> Result<OpenBranchWorktreeResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    let ctx = RepoCtx::open(&root)?;
    let _guard = repo_lock::acquire(&root, "打开工作树")?;
    validate_branch_name(&ctx, &request.branch).await?;
    let source = match (&request.track, request.create) {
        (Some(track), _) => {
            verify_ref(&ctx, &format!("{}{track}", sc::REFS_REMOTES_PREFIX), track).await?;
            BranchSource::Track(track.clone())
        }
        (None, true) => BranchSource::Create,
        (None, false) => {
            let local = format!("{}{}", sc::REFS_HEADS_PREFIX, request.branch);
            verify_ref(&ctx, &local, &request.branch).await?;
            BranchSource::Existing
        }
    };
    let (record, reused) =
        git_worktree::open_user_branch(user_root, &root, &request.branch, source)
            .await
            .map_err(map_worktree)?;
    Ok(OpenBranchWorktreeResponse {
        worktree: user_info(&record, reused).await,
        reused,
    })
}

/// 本项目的分支工作树与 Fork 对话工作树。
pub async fn list(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    user_root: &Path,
) -> Result<GitWorktreeListResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    let mut worktrees = Vec::new();
    let user_branches: Vec<_> = git_worktree::list_user_branches(user_root)
        .into_iter()
        .filter(|r| overlaps(&r.overlay.origin_root, &root))
        .collect();
    for record in &user_branches {
        worktrees.push(user_info(record, true).await);
    }
    for (thread_id, overlay) in git_worktree::session_list(user_root) {
        let is_user_branch = user_branches
            .iter()
            .any(|r| r.overlay.worktree_dir == overlay.worktree_dir);
        if is_user_branch || !overlaps(&overlay.origin_root, &root) {
            continue;
        }
        worktrees.push(GitWorktreeInfo {
            id: overlay
                .worktree_dir
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            kind: GitWorktreeKind::Fork,
            branch: overlay.branch.clone(),
            dir: overlay.project_root.to_string_lossy().into_owned(),
            origin_root: overlay.origin_root.to_string_lossy().into_owned(),
            bound_threads: vec![thread_id],
            dirty: dir_dirty(&overlay.worktree_dir).await,
        });
    }
    Ok(GitWorktreeListResponse { worktrees })
}

/// 关闭分支工作树：有改动拒绝；有对话在里面运行时需确认；分支保留。
pub async fn close(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    user_root: &Path,
    id: &str,
    gate: Gate<'_>,
) -> Result<GitWorktreeInfo, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    let record = owned_record(id, &root)?;
    ensure_confirmed(gate, &record.overlay.project_root, "关闭工作树")?;
    let _guard = repo_lock::acquire(&root, "关闭工作树")?;
    let closed = git_worktree::close_user_branch(user_root, id)
        .await
        .map_err(map_worktree)?;
    Ok(user_info(&closed, false).await)
}

/// 把对话绑定到分支工作树。
pub async fn bind_thread(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    user_root: &Path,
    id: &str,
    thread_id: &str,
    gate: Gate<'_>,
) -> Result<GitWorktreeInfo, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    owned_record(id, &root)?;
    ensure_thread_idle(gate, thread_id, "移入工作树")?;
    git_worktree::bind_thread(user_root, id, thread_id).map_err(map_worktree)?;
    let record = owned_record(id, &root)?;
    Ok(user_info(&record, false).await)
}

/// 解绑对话（目录和分支都不动）；对话不在分支工作树上时返回 `false`。
pub async fn unbind_thread(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    user_root: &Path,
    thread_id: &str,
    gate: Gate<'_>,
) -> Result<bool, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    let Some(overlay) = git_worktree::session(thread_id) else {
        return Ok(false);
    };
    if !git_worktree::is_user_branch_thread(thread_id) {
        return Ok(false);
    }
    if !overlaps(&overlay.origin_root, &root) {
        return Err(GitStatusError::new(
            crate::git_status::codes::PATH_NOT_ALLOWED,
            "对话绑定的工作树不属于当前项目".into(),
        ));
    }
    ensure_thread_idle(gate, thread_id, "移出工作树")?;
    git_worktree::unbind_thread(user_root, thread_id).map_err(map_worktree)
}

#[cfg(test)]
#[path = "branch_worktree_tests.rs"]
mod tests;
