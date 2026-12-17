//! 子代理分支卡片与设置页的命令（薄入口，逻辑在 [`crate::git_worktree::sandbox`]）。
//!
//! 卡片上的「查看差异 / 合进集成分支 / 丢弃 / 应用到工作区」与主 Agent 的 `subagent_tool` 动作走同一套宿主逻辑；
//! 命令体在 [`crate::commands::subagent_branches_core`]（与终端桥共用），这里只拿账号写锁。
//! 设计见《子代理状态与组合方案》§2.4.2。

use tauri::State;

use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::commands::subagent_branches_core::{
    self as core, to_error, IntegrationApplyInput, OP_APPLY, OP_DELETE, OP_MERGE,
};
use crate::git_worktree::sandbox::{
    self, ApplyOutcome, BranchDeleted, BranchDiff, BranchList, BranchMergeOutcome, SandboxGc,
    SandboxGcPolicy, SandboxUsage, ShadowOrphans, ShadowOrphansCleaned,
};
use crate::state::{AccountScopeToken, AppState};

/// 本对话的分支与集成分支（卡片列表）。
#[tauri::command]
#[specta::specta]
pub async fn subagent_branch_list(
    state: State<'_, AppState>,
    thread_id: String,
) -> CommandResult<BranchList> {
    core::list(&state, &thread_id).await
}

/// 分支相对起点的补丁（「查看差异」）。
#[tauri::command]
#[specta::specta]
pub async fn subagent_branch_diff(
    state: State<'_, AppState>,
    thread_id: String,
    name: String,
) -> CommandResult<BranchDiff> {
    core::diff(&state, &thread_id, &name).await
}

/// 合进本对话的集成分支（「合进集成分支」）。
#[tauri::command]
#[specta::specta]
pub async fn subagent_branch_merge(
    state: State<'_, AppState>,
    thread_id: String,
    name: String,
    strategy: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<BranchMergeOutcome> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_MERGE).await?;
    core::merge(&state, &thread_id, &name, strategy).await
}

/// 丢弃分支、归还槽位（「丢弃」）。
#[tauri::command]
#[specta::specta]
pub async fn subagent_branch_delete(
    state: State<'_, AppState>,
    thread_id: String,
    name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<BranchDeleted> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_DELETE).await?;
    core::delete(&state, &thread_id, &name).await
}

/// 集成分支的改动写进执行根目录，不提交（「应用到工作区」）。`target_root` 为 `base_root`
/// 已不存在时用户另选的同仓库目录，必须在本对话可写范围内；`repo_key` 是卡片上那一行的仓库
/// （`BranchView.repo_key`），本对话有多条集成分支时按它挑。集成分支的 `base_root` 必须在对话当前
/// 作用域内：对话换了项目时返回 `integration_out_of_scope`。
#[tauri::command]
#[specta::specta]
pub async fn subagent_integration_apply(
    state: State<'_, AppState>,
    thread_id: String,
    target_branch_override: bool,
    target_root: Option<String>,
    repo_key: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<ApplyOutcome> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_APPLY).await?;
    let input = IntegrationApplyInput {
        target_branch_override,
        target_root,
        repo_key,
    };
    core::integration_apply(&state, &thread_id, input).await
}

/// 设置页：沙箱池占用的磁盘空间。
#[tauri::command]
#[specta::specta]
pub async fn subagent_sandbox_usage(state: State<'_, AppState>) -> CommandResult<SandboxUsage> {
    sandbox::usage(&state.user_root()).await.map_err(to_error)
}

/// 设置页「清空沙箱缓存」：删除所有空闲槽位（busy / held 的不动）。
#[tauri::command]
#[specta::specta]
pub async fn subagent_sandbox_clear(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<SandboxGc> {
    let _scope_guard = account_write_guard(&state, &scope_token, "subagent_sandbox_clear").await?;
    sandbox::clear_free(&state.user_root())
        .await
        .map_err(to_error)
}

/// 设置 › 存储：可回收的无主影子仓库（建沙箱失败遗留 / 项目已不存在），只统计不删。
#[tauri::command]
#[specta::specta]
pub async fn subagent_shadow_orphans_scan(
    state: State<'_, AppState>,
) -> CommandResult<ShadowOrphans> {
    sandbox::shadow_orphans_scan(&state.user_root())
        .await
        .map_err(to_error)
}

/// 用户确认后清理无主影子仓库：不接受前端列表，宿主加锁后重新判定。
#[tauri::command]
#[specta::specta]
pub async fn subagent_shadow_orphans_clean(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<ShadowOrphansCleaned> {
    const OP: &str = "subagent_shadow_orphans_clean";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    sandbox::shadow_orphans_clean(&state.user_root())
        .await
        .map_err(to_error)
}

/// 设置页：沙箱自动回收的天数与单项目磁盘上限。
#[tauri::command]
#[specta::specta]
pub async fn subagent_sandbox_policy_get(
    state: State<'_, AppState>,
) -> CommandResult<SandboxGcPolicy> {
    Ok(sandbox::gc_policy_load(&state.user_root()))
}

/// 保存回收设置并立即按新设置回收一次（只动空闲槽位）。
#[tauri::command]
#[specta::specta]
pub async fn subagent_sandbox_policy_set(
    state: State<'_, AppState>,
    policy: SandboxGcPolicy,
    scope_token: AccountScopeToken,
) -> CommandResult<SandboxGc> {
    const OP: &str = "subagent_sandbox_policy_set";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    let user_root = state.user_root();
    sandbox::gc_policy_save(&user_root, policy).map_err(to_error)?;
    sandbox::gc(&user_root).await.map_err(to_error)
}
