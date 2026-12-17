//! `git_*` 的 Tauri command 与按调用窗口取根边界的入口（只在 GUI 宿主编译）。
//!
//! 命令体在 `commands::git_core`（与终端桥共用）；这里只按调用窗口取根边界。

use std::path::{Path, PathBuf};

use tauri::{State, Window};

use super::{with_nested_repos, workspace_roots};
use crate::commands::error::CommandResult;
use crate::commands::git_core;
use crate::git_ops::{EnsureRepoResponse, GitIdentityInput};
use crate::git_status::{GitBaselineResponse, GitStatusResponse};
use crate::state::AppState;
use crate::storage::workspace_runtime::WorkspaceRuntime;

/// 按调用窗口自己的项目（多窗口）收集工作区根，与 `WorkspaceRuntime` / `fs_guard` 对齐；
/// 规则见 [`workspace_roots`]。
fn window_workspace_roots(user_root: &Path, label: &str) -> Vec<PathBuf> {
    workspace_roots(WorkspaceRuntime::load_for_window(user_root, label))
}

/// 工作区根加上其下的子仓库根。空边界时 `git_status` / `git_file_baseline` 返回非仓库正常态；
/// 写链仍交给 `resolve_allowed_path` 拒绝。
pub(crate) fn window_allowed_roots(state: &AppState, window: &Window) -> Vec<PathBuf> {
    with_nested_repos(window_workspace_roots(&state.user_root(), window.label()))
}

/// 加载指定工作区根的 git 改动状态，供文件树 diff 徽标消费。
#[tauri::command]
#[specta::specta]
pub async fn git_status(
    state: State<'_, AppState>,
    window: Window,
    root: String,
) -> CommandResult<GitStatusResponse> {
    let user_root = state.user_root();
    let label = window.label().to_string();
    git_core::status(
        &state,
        move || window_workspace_roots(&user_root, &label),
        root,
    )
    .await
}

/// 加载指定文件在 HEAD 的基线内容，供编辑器行号槽 diff（红删/绿增/蓝改）对照。
#[tauri::command]
#[specta::specta]
pub async fn git_file_baseline(
    state: State<'_, AppState>,
    window: Window,
    path: String,
) -> CommandResult<GitBaselineResponse> {
    git_core::file_baseline(&state, &window_allowed_roots(&state, &window), path).await
}

/// 用户点「启用版本管理」（或新建项目时勾选「初始化 Git 仓库」）时把 `root`
/// 初始化为 git 仓库（init + 首提建立 HEAD）。已是仓库则幂等；打开项目不自动调用。
///
/// `identity` 为空时用用户已有的全局身份，没有则返回 `GIT_OPS_IDENTITY_MISSING`。
#[tauri::command]
#[specta::specta]
pub async fn git_ensure_repo(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    identity: Option<GitIdentityInput>,
) -> CommandResult<EnsureRepoResponse> {
    let roots = window_allowed_roots(&state, &window);
    git_core::ensure_repo(&state, &roots, root, identity).await
}
