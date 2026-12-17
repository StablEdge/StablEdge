//! 子代理分支卡片的业务体（方案 C 支10a 从 `subagent_branches.rs` 抽出）：图形版
//! `subagent_branch_*` / `subagent_integration_apply` 与终端桥 `subagent.branch.*` /
//! `subagent.integration.apply` 共用，逻辑在 [`crate::git_worktree::sandbox`]。
//!
//! 卡片上的应用只做「不提交」（提交由用户自己在 Git 面板里做）。合并、丢弃、应用的账号写锁由调用方
//! 拿（图形版 `account_write_guard`，桥 `manage::write_guard`），操作名用这里的 `OP_*`。成功后
//! `sandbox::notify_branches_on_ok` 广播 `sandbox_branches_changed`。设计见《子代理状态与组合方案》§2.4.2。

use std::path::PathBuf;

use crate::commands::error::{CommandResult, SerializableError};
use crate::git_worktree::sandbox::{
    self, ApplyOptions, ApplyOutcome, BranchDeleted, BranchDiff, BranchList, BranchMergeOutcome,
};
use crate::git_worktree::WorktreeError;
use crate::state::AppState;

/// 操作名（账号写锁与参数错误消息用，与图形版命令同名）。
pub const OP_LIST: &str = "subagent_branch_list";
pub const OP_DIFF: &str = "subagent_branch_diff";
pub const OP_MERGE: &str = "subagent_branch_merge";
pub const OP_DELETE: &str = "subagent_branch_delete";
pub const OP_APPLY: &str = "subagent_integration_apply";

/// 「应用到工作区」的选项（图形版命令的平铺参数收拢在一起，字段不变）。
#[derive(Debug, Clone, Default)]
pub struct IntegrationApplyInput {
    pub target_branch_override: bool,
    /// `base_root` 已不存在时用户另选的同仓库目录，必须在本对话可写范围内。
    pub target_root: Option<String>,
    /// 卡片上那一行的仓库（`BranchView.repo_key`），本对话有多条集成分支时按它挑。
    pub repo_key: Option<String>,
}

pub fn to_error(error: WorktreeError) -> SerializableError {
    SerializableError::new(error.code, error.message)
}

/// 对话 id 不能为空、不能带路径分隔符或 `..`（它会拼进沙箱目录）。
pub fn checked_thread(op: &str, thread_id: &str) -> CommandResult<()> {
    let unsafe_id =
        thread_id.is_empty() || thread_id.contains(['/', '\\']) || thread_id.contains("..");
    if unsafe_id {
        return Err(SerializableError::validation(format!(
            "{op}.thread_id: invalid thread id"
        )));
    }
    Ok(())
}

/// 本对话的分支与集成分支（卡片列表）。
pub async fn list(state: &AppState, thread_id: &str) -> CommandResult<BranchList> {
    checked_thread(OP_LIST, thread_id)?;
    sandbox::branch_list(&state.user_root(), thread_id)
        .await
        .map_err(to_error)
}

/// 分支相对起点的补丁（「查看差异」）。
pub async fn diff(state: &AppState, thread_id: &str, name: &str) -> CommandResult<BranchDiff> {
    checked_thread(OP_DIFF, thread_id)?;
    sandbox::branch_diff(&state.user_root(), thread_id, name)
        .await
        .map_err(to_error)
}

/// 合进本对话的集成分支（「合进集成分支」）。调用方已拿住账号写锁。
pub async fn merge(
    state: &AppState,
    thread_id: &str,
    name: &str,
    strategy: Option<String>,
) -> CommandResult<BranchMergeOutcome> {
    checked_thread(OP_MERGE, thread_id)?;
    let strategy = strategy.unwrap_or_default();
    let merged = sandbox::branch_merge(&state.user_root(), thread_id, None, name, &strategy).await;
    sandbox::notify_branches_on_ok(thread_id, merged).map_err(to_error)
}

/// 丢弃分支、归还槽位（「丢弃」）。调用方已拿住账号写锁。
pub async fn delete(state: &AppState, thread_id: &str, name: &str) -> CommandResult<BranchDeleted> {
    checked_thread(OP_DELETE, thread_id)?;
    // 卡片上只丢弃任务分支：任务分支名在对话内唯一，不用指定仓库。
    let deleted = sandbox::branch_delete(&state.user_root(), thread_id, name, None).await;
    sandbox::notify_branches_on_ok(thread_id, deleted).map_err(to_error)
}

/// 集成分支的改动写进执行根目录，不提交（「应用到工作区」）。集成分支的 `base_root` 必须在对话
/// 当前作用域内：对话换了项目时返回 `integration_out_of_scope`。调用方已拿住账号写锁。
pub async fn integration_apply(
    state: &AppState,
    thread_id: &str,
    input: IntegrationApplyInput,
) -> CommandResult<ApplyOutcome> {
    checked_thread(OP_APPLY, thread_id)?;
    if let Some(root) = &input.target_root {
        let guard = state.fs_guard.read().await;
        guard
            .validate_path_for_thread(root, Some(thread_id))
            .map_err(|e| SerializableError::validation(format!("{OP_APPLY}.target_root: {e}")))?;
    }
    let options = ApplyOptions {
        commit: false,
        target_branch_override: input.target_branch_override,
        target_root: input.target_root.map(PathBuf::from),
        repo_key: input.repo_key.filter(|key| !key.trim().is_empty()),
        exec_root: None,
    };
    let resolver = state.fs_guard.read().await.thread_scope_resolver();
    let scope = resolver.resolve_async(thread_id).await;
    let applied = sandbox::apply_in_scope(&state.user_root(), thread_id, &scope, options).await;
    sandbox::notify_branches_on_ok(thread_id, applied).map_err(to_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thread_ids_that_escape_the_sandbox_dir_are_rejected() {
        for bad in ["", "a/b", "a\\b", "..", "x..y"] {
            let error = checked_thread(OP_LIST, bad).expect_err(bad);
            assert!(error.message.starts_with(OP_LIST), "{bad}");
        }
        assert!(checked_thread(OP_MERGE, "thread-1").is_ok());
    }

    #[test]
    fn op_names_match_the_gui_commands() {
        // 写锁日志、参数错误消息里的操作名沿用图形版命令名，改名会让两边对不上。
        assert_eq!(
            [OP_LIST, OP_DIFF, OP_MERGE, OP_DELETE, OP_APPLY],
            [
                "subagent_branch_list",
                "subagent_branch_diff",
                "subagent_branch_merge",
                "subagent_branch_delete",
                "subagent_integration_apply",
            ]
        );
    }
}
