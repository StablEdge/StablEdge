//! 分支与同步：切换 / 新建分支、恢复暂存、fetch、pull。
//!
//! 切换 / 恢复暂存 / 拉取带 `confirmed`：目录里有对话或子代理在跑而未确认时返回
//! `GIT_OPS_WORKSPACE_ACTIVE`（运行单元见 [`running_units`]）。

use std::path::PathBuf;

use crate::commands::error::CommandResult;
use crate::commands::git::to_serializable;
use crate::commands::git_parallel_core::running_units;
use crate::git_ops::stash::StashRestoreResponse;
use crate::git_ops::switch::{SwitchBranchRequest, SwitchBranchResponse};
use crate::git_ops::sync::{GitFetchResponse, GitPullResponse, PullMode};
use crate::git_ops::workflow;
use crate::git_ops::{REASON_FETCH, REASON_PULL, REASON_STASH, REASON_SWITCH};
use crate::state::AppState;

use super::{emit_repo_changed, gate};

/// 切换或新建分支；有改动时按 `dirty_strategy` 带着切换或先暂存。
pub async fn switch_branch(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
    request: SwitchBranchRequest,
    confirmed: bool,
) -> CommandResult<SwitchBranchResponse> {
    let units = running_units(state).await;
    let result = workflow::switch_branch(
        &PathBuf::from(&root),
        roots,
        &request,
        gate(&units, confirmed),
    )
    .await;
    emit_repo_changed(&root, REASON_SWITCH);
    result.map_err(to_serializable)
}

/// 恢复一条自动暂存（按提交号定位）。
pub async fn stash_restore(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
    commit: String,
    confirmed: bool,
) -> CommandResult<StashRestoreResponse> {
    let units = running_units(state).await;
    let result = workflow::restore_stash(
        &PathBuf::from(&root),
        roots,
        &commit,
        gate(&units, confirmed),
    )
    .await;
    emit_repo_changed(&root, REASON_STASH);
    result.map_err(to_serializable)
}

/// 获取远端最新状态；`remote` 为空时取当前分支上游所在远端（无上游则全部远端）。
pub async fn fetch(
    roots: &[PathBuf],
    root: String,
    remote: Option<String>,
) -> CommandResult<GitFetchResponse> {
    let result = workflow::fetch(&PathBuf::from(&root), roots, remote.as_deref()).await;
    emit_repo_changed(&root, REASON_FETCH);
    result.map_err(to_serializable)
}

/// 拉取当前分支的上游（默认只快进）。
pub async fn pull(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
    mode: PullMode,
    confirmed: bool,
) -> CommandResult<GitPullResponse> {
    let units = running_units(state).await;
    let result = workflow::pull(&PathBuf::from(&root), roots, mode, gate(&units, confirmed)).await;
    emit_repo_changed(&root, REASON_PULL);
    result.map_err(to_serializable)
}
