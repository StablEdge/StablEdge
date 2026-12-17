//! 合并与冲突：合并到当前分支、中止合并、标记已解决、删除暂存、「让 Agent 处理」的背景。
//!
//! 合并与中止合并会改动目录文件，带 `confirmed`：目录里有对话 / 子代理在跑而未确认时返回
//! `GIT_OPS_WORKSPACE_ACTIVE`。

use std::path::PathBuf;

use crate::commands::error::CommandResult;
use crate::commands::git::to_serializable;
use crate::commands::git_parallel_core::running_units;
use crate::git_ops::actions;
use crate::git_ops::assist::{GitAssistContext, GitAssistRequest};
use crate::git_ops::merge::{
    GitMarkResolvedResponse, GitMergeAbortResponse, GitMergeRequest, GitMergeResponse,
};
use crate::git_ops::stash::StashDropResponse;
use crate::git_ops::{REASON_MERGE, REASON_RESOLVE, REASON_STASH};
use crate::state::AppState;

use super::{emit_repo_changed, gate, resource_dir};

/// 把分支合并到当前分支。
pub async fn merge(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
    request: GitMergeRequest,
    confirmed: bool,
) -> CommandResult<GitMergeResponse> {
    let units = running_units(state).await;
    let resources = resource_dir();
    let result = actions::merge(
        &PathBuf::from(&root),
        roots,
        &request,
        gate(&units, confirmed),
        resources.as_deref(),
    )
    .await;
    emit_repo_changed(&root, REASON_MERGE);
    result.map_err(to_serializable)
}

/// 中止合并，回到合并前（仅 `merging`）。
pub async fn merge_abort(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
    confirmed: bool,
) -> CommandResult<GitMergeAbortResponse> {
    let units = running_units(state).await;
    let result = actions::merge_abort(&PathBuf::from(&root), roots, gate(&units, confirmed)).await;
    emit_repo_changed(&root, REASON_MERGE);
    result.map_err(to_serializable)
}

/// 标记冲突文件已解决；仍含冲突标记的文件需 `force = true` 才写入。
pub async fn mark_resolved(
    roots: &[PathBuf],
    root: String,
    paths: Vec<String>,
    force: bool,
) -> CommandResult<GitMarkResolvedResponse> {
    let result = actions::mark_resolved(&PathBuf::from(&root), roots, &paths, force).await;
    emit_repo_changed(&root, REASON_RESOLVE);
    result.map_err(to_serializable)
}

/// 按提交号删除一条暂存。
pub async fn stash_drop(
    roots: &[PathBuf],
    root: String,
    commit: String,
) -> CommandResult<StashDropResponse> {
    let result = actions::stash_drop(&PathBuf::from(&root), roots, &commit).await;
    emit_repo_changed(&root, REASON_STASH);
    result.map_err(to_serializable)
}

/// 「让 Agent 处理」的背景事实（客户端按界面语言拼成消息）。
pub async fn assist_context(
    roots: &[PathBuf],
    root: String,
    request: GitAssistRequest,
) -> CommandResult<GitAssistContext> {
    actions::assist_context(&PathBuf::from(root), roots, &request)
        .await
        .map_err(to_serializable)
}
