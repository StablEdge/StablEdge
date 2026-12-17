//! Git 状态栏合并与冲突命令（薄入口）：合并到当前分支、中止合并、标记已解决、删除暂存、
//! 「让 Agent 处理」的背景。
//!
//! 只做「取本窗口的工作区边界 → 调 [`crate::commands::git_core`]」，命令体与终端桥共用。
//! 合并与中止合并会改动目录文件，带 `confirmed`：目录里有对话 / 子代理在跑而未确认时返回
//! `GIT_OPS_WORKSPACE_ACTIVE`。写操作结束后（含失败与冲突）广播 `git_repo_changed`。

use tauri::{State, Window};

use crate::commands::error::CommandResult;
use crate::commands::git::window_allowed_roots;
use crate::commands::git_core;
use crate::git_ops::assist::{GitAssistContext, GitAssistRequest};
use crate::git_ops::merge::{
    GitMarkResolvedResponse, GitMergeAbortResponse, GitMergeRequest, GitMergeResponse,
};
use crate::git_ops::stash::StashDropResponse;
use crate::state::AppState;

/// 把分支合并到当前分支。
#[tauri::command]
#[specta::specta]
pub async fn git_merge(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    request: GitMergeRequest,
    confirmed: bool,
) -> CommandResult<GitMergeResponse> {
    let roots = window_allowed_roots(&state, &window);
    git_core::merge(&state, &roots, root, request, confirmed).await
}

/// 中止合并，回到合并前（仅 `merging`）。
#[tauri::command]
#[specta::specta]
pub async fn git_merge_abort(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    confirmed: bool,
) -> CommandResult<GitMergeAbortResponse> {
    let roots = window_allowed_roots(&state, &window);
    git_core::merge_abort(&state, &roots, root, confirmed).await
}

/// 标记冲突文件已解决；仍含冲突标记的文件需 `force = true` 才写入。
#[tauri::command]
#[specta::specta]
pub async fn git_mark_resolved(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    paths: Vec<String>,
    force: bool,
) -> CommandResult<GitMarkResolvedResponse> {
    git_core::mark_resolved(&window_allowed_roots(&state, &window), root, paths, force).await
}

/// 按提交号删除一条暂存。
#[tauri::command]
#[specta::specta]
pub async fn git_stash_drop(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    commit: String,
) -> CommandResult<StashDropResponse> {
    git_core::stash_drop(&window_allowed_roots(&state, &window), root, commit).await
}

/// 「让 Agent 处理」的背景事实（前端按界面语言拼成消息）。
#[tauri::command]
#[specta::specta]
pub async fn git_assist_context(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    request: GitAssistRequest,
) -> CommandResult<GitAssistContext> {
    git_core::assist_context(&window_allowed_roots(&state, &window), root, request).await
}
