//! 分支与同步的域入口（状态栏 P1）：统一做「边界校验 → 运行保护 → 绑定成员仓库 → 同仓库互斥」，
//! 再委托 [`super::branch`] / [`super::switch`] / [`super::stash`] / [`super::sync`]。
//!
//! 会整体替换目录文件的操作（切换、拉取、恢复暂存）要过 [`activity::ensure_confirmed`]：
//! 目录里有对话 / 子代理在跑且未确认时返回 `GIT_OPS_WORKSPACE_ACTIVE`。fetch 只更新远程引用，不拦。

use std::path::{Path, PathBuf};

use crate::git_status::error::GitStatusError;

use super::activity::{self, ensure_confirmed, Gate, RunningUnit, WorkspaceActivityResponse};
use super::auth_env::RepoCtx;
use super::branch::GitBranchesResponse;
use super::repo_lock;
use super::stash::StashRestoreResponse;
use super::switch::{SwitchBranchRequest, SwitchBranchResponse};
use super::sync::{GitFetchResponse, GitPullResponse, PullMode};
use super::{branch, op_state, resolve_git_root, stash, switch, sync};

/// 列出分支（只读，不加写锁）。
pub async fn list_branches(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
) -> Result<GitBranchesResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    branch::list_branches(&root).await
}

/// 这个根目录下正在运行的对话 / 子代理。
pub fn workspace_activity(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    units: &[RunningUnit],
) -> Result<WorkspaceActivityResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    Ok(WorkspaceActivityResponse {
        items: activity::touching(units, &root),
        root: root.to_string_lossy().into_owned(),
    })
}

/// 切换 / 新建分支。
pub async fn switch_branch(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    request: &SwitchBranchRequest,
    gate: Gate<'_>,
) -> Result<SwitchBranchResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    ensure_confirmed(gate, &root, "切换分支")?;
    let ctx = RepoCtx::open(&root)?;
    let _guard = repo_lock::acquire(&root, "切换分支")?;
    op_state::ensure_idle(&ctx, "切换分支").await?;
    switch::switch_branch(&ctx, request).await
}

/// 恢复一条自动暂存。
pub async fn restore_stash(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    commit: &str,
    gate: Gate<'_>,
) -> Result<StashRestoreResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    ensure_confirmed(gate, &root, "恢复暂存")?;
    let ctx = RepoCtx::open(&root)?;
    let _guard = repo_lock::acquire(&root, "恢复暂存")?;
    op_state::ensure_idle(&ctx, "恢复暂存").await?;
    stash::restore_stash(&ctx, commit).await
}

/// 获取远端最新状态。
pub async fn fetch(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    remote: Option<&str>,
) -> Result<GitFetchResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    let mut ctx = RepoCtx::open(&root)?;
    let guard = repo_lock::acquire(&root, "获取远端")?;
    ctx.attach_cancel(&guard);
    sync::fetch(&mut ctx, remote).await
}

/// 拉取当前分支的上游。
pub async fn pull(
    requested_root: &Path,
    allowed_roots: &[PathBuf],
    mode: PullMode,
    gate: Gate<'_>,
) -> Result<GitPullResponse, GitStatusError> {
    let root = resolve_git_root(requested_root, allowed_roots)?;
    ensure_confirmed(gate, &root, "拉取")?;
    let mut ctx = RepoCtx::open(&root)?;
    let guard = repo_lock::acquire(&root, "拉取")?;
    op_state::ensure_idle(&ctx, "拉取").await?;
    ctx.attach_cancel(&guard);
    sync::pull(&mut ctx, mode).await
}

#[cfg(test)]
#[path = "workflow_tests.rs"]
mod tests;
