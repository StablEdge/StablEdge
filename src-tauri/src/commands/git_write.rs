//! Git 状态栏写操作命令（薄入口）：分支列表 / 切换 / 恢复暂存 / fetch / pull。
//!
//! 只做「取本窗口的工作区边界 → 调 [`crate::commands::git_core`]」，命令体与终端桥共用。
//! SSH 远程工作区没有本机 Git 根，边界为空，写操作由域入口按越权拒绝。
//!
//! 切换 / 恢复暂存 / 拉取带 `confirmed`：目录里有对话或子代理在跑而未确认时返回
//! `GIT_OPS_WORKSPACE_ACTIVE`（运行单元见 [`crate::commands::git_parallel_core::running_units`]）。

use tauri::{State, Window};

use crate::commands::error::CommandResult;
use crate::commands::git::window_allowed_roots;
use crate::commands::git_core;
use crate::git_ops::branch::GitBranchesResponse;
use crate::git_ops::stash::StashRestoreResponse;
use crate::git_ops::switch::{SwitchBranchRequest, SwitchBranchResponse};
use crate::git_ops::sync::{GitFetchResponse, GitPullResponse, PullMode};
use crate::state::AppState;

/// 列出仓库的本地 / 远程分支（只读本地 refs）。
#[tauri::command]
#[specta::specta]
pub async fn git_branches(
    state: State<'_, AppState>,
    window: Window,
    root: String,
) -> CommandResult<GitBranchesResponse> {
    git_core::branches(&window_allowed_roots(&state, &window), root).await
}

/// 切换或新建分支；有改动时按 `dirty_strategy` 带着切换或先暂存。
#[tauri::command]
#[specta::specta]
pub async fn git_switch_branch(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    request: SwitchBranchRequest,
    confirmed: bool,
) -> CommandResult<SwitchBranchResponse> {
    let roots = window_allowed_roots(&state, &window);
    git_core::switch_branch(&state, &roots, root, request, confirmed).await
}

/// 恢复一条自动暂存（按提交号定位）。
#[tauri::command]
#[specta::specta]
pub async fn git_stash_restore(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    commit: String,
    confirmed: bool,
) -> CommandResult<StashRestoreResponse> {
    let roots = window_allowed_roots(&state, &window);
    git_core::stash_restore(&state, &roots, root, commit, confirmed).await
}

/// 获取远端最新状态；`remote` 为空时取当前分支上游所在远端（无上游则全部远端）。
#[tauri::command]
#[specta::specta]
pub async fn git_fetch(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    remote: Option<String>,
) -> CommandResult<GitFetchResponse> {
    git_core::fetch(&window_allowed_roots(&state, &window), root, remote).await
}

/// 拉取当前分支的上游（默认只快进）。
#[tauri::command]
#[specta::specta]
pub async fn git_pull(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    mode: PullMode,
    confirmed: bool,
) -> CommandResult<GitPullResponse> {
    let roots = window_allowed_roots(&state, &window);
    git_core::pull(&state, &roots, root, mode, confirmed).await
}
