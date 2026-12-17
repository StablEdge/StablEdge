//! Git 状态栏提交与推送命令（薄入口）：提交、身份、推送 / 推送到所有远端、取消、
//! 推送地址与远端增删。
//!
//! 只做「取本窗口的工作区边界 → 调 [`crate::commands::git_core`]」，命令体与终端桥共用。
//! 写操作结束后（含失败）都广播 `git_repo_changed`，其他窗口据此刷新。

use tauri::{State, Window};

use crate::commands::error::CommandResult;
use crate::commands::git::window_allowed_roots;
use crate::commands::git_core;
use crate::git_ops::actions::GitCancelResponse;
use crate::git_ops::commit::{GitCommitRequest, GitCommitResponse};
use crate::git_ops::identity::GitIdentityResponse;
use crate::git_ops::push::{GitPushAllResponse, GitPushRequest, GitPushResponse};
use crate::git_ops::push_urls::GitPushUrlsResponse;
use crate::git_ops::suggest::{GitSuggestRequest, GitSuggestResponse};
use crate::git_ops::GitIdentityInput;
use crate::state::AppState;

/// 提交勾选的文件，或完成合并（`mode = merge`）。
#[tauri::command]
#[specta::specta]
pub async fn git_commit(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    request: GitCommitRequest,
) -> CommandResult<GitCommitResponse> {
    git_core::commit(&window_allowed_roots(&state, &window), root, request).await
}

/// 取消该仓库正在执行的提交钩子 / fetch / pull / push。
#[tauri::command]
#[specta::specta]
pub async fn git_cancel(
    state: State<'_, AppState>,
    window: Window,
    root: String,
) -> CommandResult<GitCancelResponse> {
    git_core::cancel(&window_allowed_roots(&state, &window), root)
}

/// 推送当前分支；无上游时 `set_upstream` 发布；`url` 只重试一个推送地址。
#[tauri::command]
#[specta::specta]
pub async fn git_push(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    request: GitPushRequest,
) -> CommandResult<GitPushResponse> {
    git_core::push(&window_allowed_roots(&state, &window), root, request).await
}

/// 推送当前分支到所有远端，逐个执行并汇总。
#[tauri::command]
#[specta::specta]
pub async fn git_push_all(
    state: State<'_, AppState>,
    window: Window,
    root: String,
) -> CommandResult<GitPushAllResponse> {
    git_core::push_all(&window_allowed_roots(&state, &window), root).await
}

/// 当前仓库生效的提交身份与来源。
#[tauri::command]
#[specta::specta]
pub async fn git_identity_get(
    state: State<'_, AppState>,
    window: Window,
    root: String,
) -> CommandResult<GitIdentityResponse> {
    git_core::identity_get(&window_allowed_roots(&state, &window), root).await
}

/// 写入提交身份（默认只写当前仓库）。
#[tauri::command]
#[specta::specta]
pub async fn git_identity_set(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    identity: GitIdentityInput,
) -> CommandResult<GitIdentityResponse> {
    git_core::identity_set(&window_allowed_roots(&state, &window), root, identity).await
}

/// AI 起草提交信息 / 合并请求描述：宿主收集并截断 diff、过滤敏感文件，按 `modelKey` 交给 sidecar。
#[tauri::command]
#[specta::specta]
pub async fn git_commit_message_suggest(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    request: GitSuggestRequest,
) -> CommandResult<GitSuggestResponse> {
    let roots = window_allowed_roots(&state, &window);
    git_core::suggest(&state, &roots, root, request).await
}

/// 给远端添加一个推送地址（第一次添加时保留原地址）。
#[tauri::command]
#[specta::specta]
pub async fn git_push_url_add(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    remote: String,
    url: String,
) -> CommandResult<GitPushUrlsResponse> {
    git_core::push_url_add(&window_allowed_roots(&state, &window), root, remote, url).await
}

/// 移除一个推送地址（参数为展示地址）。
#[tauri::command]
#[specta::specta]
pub async fn git_push_url_remove(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    remote: String,
    url: String,
) -> CommandResult<GitPushUrlsResponse> {
    git_core::push_url_remove(&window_allowed_roots(&state, &window), root, remote, url).await
}

/// 添加远端（发布到新建的平台仓库，或用户粘贴的地址）。
#[tauri::command]
#[specta::specta]
pub async fn git_remote_add(
    state: State<'_, AppState>,
    window: Window,
    root: String,
    name: String,
    url: String,
) -> CommandResult<GitPushUrlsResponse> {
    git_core::remote_add(&window_allowed_roots(&state, &window), root, name, url).await
}
