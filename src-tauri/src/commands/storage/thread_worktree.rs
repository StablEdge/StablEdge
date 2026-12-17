//! 在独立工作树里继续的对话：`thread_worktree_list` / `thread_worktree_finish`。
//!
//! 工作树由会话 Fork（`thread_fork` 的 `worktree: true`）创建，见 [`crate::git_worktree`]。
//! 结束 = 改动提交到工作树分支、移除目录，分支留给用户或 Agent 合并；删除对话时自动结束。
//! 模型从访问范围（`/secure/config/scope` 的 `worktree`）得知自己在不在工作树里。

use serde::Serialize;
#[cfg(feature = "gui")]
use tauri::State;

#[cfg(feature = "gui")]
use crate::commands::error::{CommandResult, SerializableError};
use crate::git_worktree::{self, WorktreeOverlay};
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use crate::state::AppState;

const DELETE_MESSAGE: &str = "stabledge: 删除对话前保存工作树改动";

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadWorktreeInfo {
    pub thread_id: String,
    pub branch: String,
    pub base: String,
    /// 原项目根（对话作用域里的项目路径）。
    pub origin_root: String,
    /// 工作树里与原项目根对应的目录：文件树与 Git 面板跟到这里。
    pub project_root: String,
    /// 绑定在用户分支的工作树上（状态栏「在新工作树中打开」）：只能解绑，不能「结束」。
    pub user_branch: bool,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadWorktreeState {
    pub sessions: Vec<ThreadWorktreeInfo>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadWorktreeFinished {
    pub branch: String,
    pub base: String,
    pub commits: u32,
    pub diff_stat: String,
    /// false 时没有任何改动，分支已删除。
    pub changed: bool,
}

fn info(thread_id: String, overlay: &WorktreeOverlay) -> ThreadWorktreeInfo {
    ThreadWorktreeInfo {
        branch: overlay.branch.clone(),
        base: overlay.base.clone(),
        origin_root: overlay.origin_root.to_string_lossy().into_owned(),
        project_root: overlay.project_root.to_string_lossy().into_owned(),
        user_branch: git_worktree::is_user_branch_thread(&thread_id),
        thread_id,
    }
}

/// 当前账号下在工作树里的对话。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn thread_worktree_list(
    state: State<'_, AppState>,
) -> CommandResult<ThreadWorktreeState> {
    let user_root = state.user_root();
    Ok(ThreadWorktreeState {
        sessions: git_worktree::session_list(&user_root)
            .into_iter()
            .map(|(thread_id, overlay)| info(thread_id, &overlay))
            .collect(),
    })
}

/// 结束对话的工作树：先停掉 Agent 在里面开的终端，再提交改动并移除目录。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn thread_worktree_finish(
    state: State<'_, AppState>,
    thread_id: String,
    message: String,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadWorktreeFinished> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "thread_worktree_finish",
    )?;
    if git_worktree::session(&thread_id).is_none() {
        return Err(SerializableError::validation("这条对话不在工作树里"));
    }
    // 分支工作树检出的是用户自己的分支：不能走「提交并移除」，在分支面板里解绑或关闭。
    if git_worktree::is_user_branch_thread(&thread_id) {
        return Err(SerializableError::validation(
            "这条对话绑定的是分支工作树：在分支面板中解绑或关闭工作树",
        ));
    }
    state.terminal.kill_agent_thread(&thread_id).await;
    let done = git_worktree::finish_session(&state.user_root(), &thread_id, &message)
        .await
        .map_err(|e| SerializableError::validation(e.to_string()))?;
    Ok(ThreadWorktreeFinished {
        branch: done.branch,
        base: done.base,
        commits: done.commits,
        diff_stat: done.diff_stat,
        changed: done.changed,
    })
}

/// 删除对话时结束它的 Agent 终端、收尾工作树、清掉它的对话安全档与访问范围覆盖，最后收尾任务关联；失败只记日志，不挡删除。
pub(super) async fn settle_on_delete(state: &AppState, thread_id: &str) {
    crate::thread_safety::write::on_thread_deleted(state, thread_id).await;
    crate::thread_access_scope::write::on_thread_deleted(&state.user_root(), thread_id).await;
    // 不论有没有工作树都要收：Agent 常驻终端绑在对话上，对话没了就再没人会关它。
    state.terminal.kill_agent_thread(thread_id).await;
    match git_worktree::discard_session(&state.user_root(), thread_id, DELETE_MESSAGE).await {
        Ok(Some(done)) => tracing::info!(
            thread_id,
            branch = %done.branch,
            commits = done.commits,
            "settled worktree of deleted thread"
        ),
        Ok(None) => {}
        Err(error) => tracing::warn!(thread_id, %error, "worktree settle on delete failed"),
    }
    crate::commands::issue_store::on_thread_deleted(state.user_root(), thread_id.to_owned()).await;
}
