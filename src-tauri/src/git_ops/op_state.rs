//! 写链侧的进行中状态守卫（§4.8.2）：判断复用只读域的
//! [`crate::git_status::op_state`]，这里补上冲突列表与「合并中禁止」的统一报错。
//!
//! 合并中 / 有冲突时切换分支、拉取、再次合并、推送全部拒绝，提交只能走完成合并模式；
//! 外部 rebase / cherry-pick 等进行中时状态栏不做任何写入。

use crate::git_status::error::GitStatusError;
use crate::git_status::op_state::{detect_for_root, GitOperation, OpState};

use super::auth_env::RepoCtx;
use super::codes;
use super::sync::unmerged_files;

/// 当前进行中状态与冲突文件（绝对路径）。
pub(super) async fn current(ctx: &RepoCtx) -> (OpState, Vec<String>) {
    let conflicts = unmerged_files(ctx).await;
    (detect_for_root(&ctx.root, !conflicts.is_empty()), conflicts)
}

fn describe(state: &OpState) -> &'static str {
    match state.operation {
        GitOperation::Merging => "仓库正在合并中",
        GitOperation::Conflicted => "仓库有未解决的冲突",
        GitOperation::External => "终端里有一个 rebase / cherry-pick 等操作正在进行",
        GitOperation::None => "",
    }
}

/// 没有任何进行中的操作才放行；否则返回 `OPERATION_IN_PROGRESS`。
pub(super) async fn ensure_idle(ctx: &RepoCtx, op: &str) -> Result<OpState, GitStatusError> {
    let (state, _) = current(ctx).await;
    if state.in_progress() {
        return Err(GitStatusError::new(
            codes::OPERATION_IN_PROGRESS,
            format!("{}，暂不能{op}", describe(&state)),
        ));
    }
    Ok(state)
}

/// 要求处于指定状态（如完成合并要求 `merging`）；否则返回 `OPERATION_IN_PROGRESS`。
pub(super) async fn ensure_operation(
    ctx: &RepoCtx,
    expected: GitOperation,
    op: &str,
) -> Result<Vec<String>, GitStatusError> {
    let (state, conflicts) = current(ctx).await;
    if state.operation != expected {
        let reason = if state.in_progress() {
            describe(&state)
        } else {
            "仓库没有进行中的合并"
        };
        return Err(GitStatusError::new(
            codes::OPERATION_IN_PROGRESS,
            format!("{reason}，不能{op}"),
        ));
    }
    Ok(conflicts)
}
