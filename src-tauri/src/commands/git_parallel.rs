//! 多分支并行（状态栏 §4.7）命令（薄入口）：运行占用查询与分支工作树。
//!
//! 只做「取本窗口的工作区边界 → 调 [`crate::commands::git_parallel_core`]」，命令体与终端桥共用；
//! 运行单元的收集也在那里（`running_units`）。

use tauri::{State, Window};

use crate::commands::error::CommandResult;
use crate::commands::git::window_allowed_roots;
use crate::commands::git_parallel_core as parallel;
use crate::git_ops::activity::WorkspaceActivityResponse;
use crate::git_ops::branch_worktree::{
    GitWorktreeInfo, GitWorktreeListResponse, OpenBranchWorktreeRequest, OpenBranchWorktreeResponse,
};
use crate::state::AppState;

/// 某个根目录下正在运行的对话 / 子代理（二次确认弹窗的数据来源）。
#[tauri::command]
#[specta::specta]
pub async fn git_workspace_activity(
    state: State<'_, AppState>,
    window: Window,
    root: String,
) -> CommandResult<WorkspaceActivityResponse> {
    let roots = window_allowed_roots(&state, &window);
    parallel::activity(&state, &roots, root).await
}

/// 为分支打开工作树（已有则复用）；远程分支先建同名本地跟踪分支。
#[tauri::command]
#[specta::specta]
pub async fn git_worktree_open_branch(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    request: OpenBranchWorktreeRequest,
) -> CommandResult<OpenBranchWorktreeResponse> {
    let roots = window_allowed_roots(&state, &window);
    parallel::worktree_open(&state, &roots, root, request).await
}

/// 本项目的分支工作树与 Fork 对话工作树。
#[tauri::command]
#[specta::specta]
pub async fn git_worktree_list(
    state: State<'_, AppState>,
    window: Window,
    root: String,
) -> CommandResult<GitWorktreeListResponse> {
    let roots = window_allowed_roots(&state, &window);
    parallel::worktree_list(&state, &roots, root).await
}

/// 关闭分支工作树（分支保留）；有未提交改动时拒绝，有对话在里面运行时需 `confirmed`。
#[tauri::command]
#[specta::specta]
pub async fn git_worktree_close(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    id: String,
    confirmed: bool,
) -> CommandResult<GitWorktreeInfo> {
    let roots = window_allowed_roots(&state, &window);
    parallel::worktree_close(&state, &roots, root, id, confirmed).await
}

/// 把对话绑定到分支工作树（之后它的文件工具、终端都落在工作树里）。
#[tauri::command]
#[specta::specta]
pub async fn git_worktree_bind_thread(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    id: String,
    thread_id: String,
    confirmed: bool,
) -> CommandResult<GitWorktreeInfo> {
    let roots = window_allowed_roots(&state, &window);
    parallel::worktree_bind(&state, &roots, root, id, thread_id, confirmed).await
}

/// 把对话移出分支工作树（目录和分支都不动）；返回它原来是否绑定在分支工作树上。
#[tauri::command]
#[specta::specta]
pub async fn git_worktree_unbind_thread(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    thread_id: String,
    confirmed: bool,
) -> CommandResult<bool> {
    let roots = window_allowed_roots(&state, &window);
    parallel::worktree_unbind(&state, &roots, root, thread_id, confirmed).await
}
