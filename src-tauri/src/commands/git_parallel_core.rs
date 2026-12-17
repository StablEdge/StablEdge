//! 多分支并行（状态栏 §4.7）的业务体（方案 C 支10a）：运行占用与分支工作树，图形版
//! `git_parallel` 命令与终端桥 `git.activity` / `git.worktree.*` 共用。
//!
//! 运行中的执行单元在这里从 `AppState` 收集（[`running_units`]），交给
//! [`crate::git_ops::activity`] 做纯判断；切换 / 拉取 / 恢复暂存 / 合并（`git_core`）共用同一来源。

use std::path::PathBuf;

use crate::commands::error::CommandResult;
use crate::commands::git::to_serializable;
use crate::commands::git_core::emit_repo_changed;
use crate::git_ops::activity::{ActivityKind, Gate, RunningUnit, WorkspaceActivityResponse};
use crate::git_ops::branch_worktree::{
    self, GitWorktreeInfo, GitWorktreeListResponse, OpenBranchWorktreeRequest,
    OpenBranchWorktreeResponse,
};
use crate::git_ops::workflow;
use crate::git_ops::REASON_WORKTREE;
use crate::state::AppState;

/// 所有窗口与终端里正在运行的对话（流登记表）与子代理（工作树登记表、sidecar 上报），及其执行根。
///
/// 对话的执行根：在工作树里（Fork / 分支工作树）取工作树目录，否则取作用域的本地根。
pub(crate) async fn running_units(state: &AppState) -> Vec<RunningUnit> {
    let streams = state.stream_abort.read().await.active_streams();
    let resolver = state.fs_guard.read().await.thread_scope_resolver();
    let mut units = Vec::with_capacity(streams.len());
    for stream in streams {
        let exec_roots = match crate::git_worktree::session(&stream.thread_id) {
            Some(overlay) => vec![overlay.project_root.clone()],
            None => resolver
                .resolve_async(&stream.thread_id)
                .await
                .local_roots(),
        };
        units.push(RunningUnit {
            kind: ActivityKind::Conversation,
            thread_id: stream.thread_id,
            scope_id: None,
            exec_roots,
        });
    }
    for (scope_id, overlay) in crate::git_worktree::subagent_overlays() {
        units.push(RunningUnit {
            kind: ActivityKind::Subagent,
            thread_id: overlay.parent_thread_id.clone(),
            scope_id: Some(scope_id),
            exec_roots: vec![overlay.project_root.clone()],
        });
    }
    // sidecar 上报的 direct / 只读子代理（执行根是主对话的执行根目录）。
    units.extend(crate::git_ops::activity_registry::units());
    units
}

/// 某个根目录下正在运行的对话 / 子代理（二次确认的数据来源）。
pub async fn activity(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
) -> CommandResult<WorkspaceActivityResponse> {
    let units = running_units(state).await;
    workflow::workspace_activity(&PathBuf::from(root), roots, &units).map_err(to_serializable)
}

/// 为分支打开工作树（已有则复用）；远程分支先建同名本地跟踪分支。
pub async fn worktree_open(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
    request: OpenBranchWorktreeRequest,
) -> CommandResult<OpenBranchWorktreeResponse> {
    let result =
        branch_worktree::open_branch(&PathBuf::from(&root), roots, &state.user_root(), &request)
            .await;
    emit_repo_changed(&root, REASON_WORKTREE);
    result.map_err(to_serializable)
}

/// 本项目的分支工作树与 Fork 对话工作树。
pub async fn worktree_list(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
) -> CommandResult<GitWorktreeListResponse> {
    branch_worktree::list(&PathBuf::from(root), roots, &state.user_root())
        .await
        .map_err(to_serializable)
}

/// 关闭分支工作树（分支保留）；有未提交改动时拒绝，有对话在里面运行时需 `confirmed`。
pub async fn worktree_close(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
    id: String,
    confirmed: bool,
) -> CommandResult<GitWorktreeInfo> {
    let units = running_units(state).await;
    let result = branch_worktree::close(
        &PathBuf::from(&root),
        roots,
        &state.user_root(),
        &id,
        Gate {
            units: &units,
            confirmed,
        },
    )
    .await;
    emit_repo_changed(&root, REASON_WORKTREE);
    result.map_err(to_serializable)
}

/// 把对话绑定到分支工作树（之后它的文件工具、终端都落在工作树里）。
pub async fn worktree_bind(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
    id: String,
    thread_id: String,
    confirmed: bool,
) -> CommandResult<GitWorktreeInfo> {
    let units = running_units(state).await;
    branch_worktree::bind_thread(
        &PathBuf::from(root),
        roots,
        &state.user_root(),
        &id,
        &thread_id,
        Gate {
            units: &units,
            confirmed,
        },
    )
    .await
    .map_err(to_serializable)
}

/// 把对话移出分支工作树（目录和分支都不动）；返回它原来是否绑定在分支工作树上。
pub async fn worktree_unbind(
    state: &AppState,
    roots: &[PathBuf],
    root: String,
    thread_id: String,
    confirmed: bool,
) -> CommandResult<bool> {
    let units = running_units(state).await;
    branch_worktree::unbind_thread(
        &PathBuf::from(root),
        roots,
        &state.user_root(),
        &thread_id,
        Gate {
            units: &units,
            confirmed,
        },
    )
    .await
    .map_err(to_serializable)
}
