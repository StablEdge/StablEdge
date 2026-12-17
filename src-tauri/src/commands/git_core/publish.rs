//! 提交与推送：提交、取消、推送 / 推送到所有远端、身份写入、AI 起草、推送地址与远端增删。
//!
//! 写操作结束后（含失败）都广播 `git_repo_changed`，其他窗口与终端据此刷新。

use std::path::PathBuf;

use crate::commands::error::CommandResult;
use crate::commands::git::to_serializable;
use crate::git_ops::actions::{self, GitCancelResponse};
use crate::git_ops::commit::{GitCommitRequest, GitCommitResponse};
use crate::git_ops::identity::GitIdentityResponse;
use crate::git_ops::push::{GitPushAllResponse, GitPushRequest, GitPushResponse};
use crate::git_ops::push_urls::GitPushUrlsResponse;
use crate::git_ops::suggest::{GitSuggestRequest, GitSuggestResponse};
use crate::git_ops::{
    GitIdentityInput, REASON_COMMIT, REASON_IDENTITY, REASON_PUSH, REASON_REMOTE,
};
use crate::state::AppState;

use super::{emit_repo_changed, resource_dir};

/// 提交勾选的文件，或完成合并（`mode = merge`）。
pub async fn commit(
    roots: &[PathBuf],
    root: String,
    request: GitCommitRequest,
) -> CommandResult<GitCommitResponse> {
    let resources = resource_dir();
    let result =
        actions::commit(&PathBuf::from(&root), roots, &request, resources.as_deref()).await;
    emit_repo_changed(&root, REASON_COMMIT);
    result.map_err(to_serializable)
}

/// 取消该仓库正在执行的提交钩子 / fetch / pull / push。
pub fn cancel(roots: &[PathBuf], root: String) -> CommandResult<GitCancelResponse> {
    actions::cancel(&PathBuf::from(root), roots).map_err(to_serializable)
}

/// 推送当前分支；无上游时 `set_upstream` 发布；`url` 只重试一个推送地址。
pub async fn push(
    roots: &[PathBuf],
    root: String,
    request: GitPushRequest,
) -> CommandResult<GitPushResponse> {
    let result = actions::push(&PathBuf::from(&root), roots, &request).await;
    emit_repo_changed(&root, REASON_PUSH);
    result.map_err(to_serializable)
}

/// 推送当前分支到所有远端，逐个执行并汇总。
pub async fn push_all(roots: &[PathBuf], root: String) -> CommandResult<GitPushAllResponse> {
    let result = actions::push_all(&PathBuf::from(&root), roots).await;
    emit_repo_changed(&root, REASON_PUSH);
    result.map_err(to_serializable)
}

/// 写入提交身份（默认只写当前仓库）。
pub async fn identity_set(
    roots: &[PathBuf],
    root: String,
    identity: GitIdentityInput,
) -> CommandResult<GitIdentityResponse> {
    let result = actions::identity_set(&PathBuf::from(&root), roots, &identity).await;
    emit_repo_changed(&root, REASON_IDENTITY);
    result.map_err(to_serializable)
}

/// AI 起草提交信息 / 合并请求描述：宿主收集并截断 diff、过滤敏感文件，按 `modelKey` 交给 sidecar。
pub async fn suggest(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
    request: GitSuggestRequest,
) -> CommandResult<GitSuggestResponse> {
    let generation = *state.sidecar_generation.read().await;
    actions::suggest(&PathBuf::from(root), roots, &request, generation)
        .await
        .map_err(to_serializable)
}

/// 给远端添加一个推送地址（第一次添加时保留原地址）。
pub async fn push_url_add(
    roots: &[PathBuf],
    root: String,
    remote: String,
    url: String,
) -> CommandResult<GitPushUrlsResponse> {
    let result = actions::push_url_add(&PathBuf::from(&root), roots, &remote, &url).await;
    emit_repo_changed(&root, REASON_REMOTE);
    result.map_err(to_serializable)
}

/// 移除一个推送地址（参数为展示地址）。
pub async fn push_url_remove(
    roots: &[PathBuf],
    root: String,
    remote: String,
    url: String,
) -> CommandResult<GitPushUrlsResponse> {
    let result = actions::push_url_remove(&PathBuf::from(&root), roots, &remote, &url).await;
    emit_repo_changed(&root, REASON_REMOTE);
    result.map_err(to_serializable)
}

/// 添加远端（发布到新建的平台仓库，或用户粘贴的地址）。
pub async fn remote_add(
    roots: &[PathBuf],
    root: String,
    name: String,
    url: String,
) -> CommandResult<GitPushUrlsResponse> {
    let result = actions::remote_add(&PathBuf::from(&root), roots, &name, &url).await;
    emit_repo_changed(&root, REASON_REMOTE);
    result.map_err(to_serializable)
}
