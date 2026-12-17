//! `/secure/worktree/*` — 可操作子代理的隔离工作树（见 [`crate::git_worktree`]）。

use super::super::SecurityState;
use crate::git_worktree::{self, WorktreeCreated, WorktreeError, WorktreeFinished};
use crate::security::error::SecurityError;
use crate::security::thread_scope::ThreadScope;
use axum::{extract::State, Json};
use serde::Deserialize;

#[derive(Deserialize)]
pub(crate) struct WorktreeCreateRequest {
    thread_id: String,
}

#[derive(Deserialize)]
pub(crate) struct WorktreeFinishRequest {
    scope_id: String,
    #[serde(default)]
    message: String,
}

fn to_security_error(error: WorktreeError) -> SecurityError {
    if error.code == git_worktree::ERROR_GIT_FAILED {
        SecurityError::SandboxExecution(error.to_string())
    } else {
        SecurityError::Validation(error.to_string())
    }
}

/// `POST /secure/worktree/create` — 为对话绑定的本地项目建一份工作树。
///
/// 只认单个本地项目：联调组、SSH 与全局对话没有唯一的仓库根。
pub(crate) async fn worktree_create(
    State(state): State<SecurityState>,
    Json(req): Json<WorktreeCreateRequest>,
) -> Result<Json<WorktreeCreated>, SecurityError> {
    let thread_id = req.thread_id.trim();
    if thread_id.is_empty() || git_worktree::subagent_overlay(thread_id).is_some() {
        return Err(SecurityError::Validation(
            "thread_id must be a conversation thread".into(),
        ));
    }
    if git_worktree::session(thread_id).is_some() {
        return Err(SecurityError::Validation(format!(
            "{}: 这条对话已经在独立工作树里，operator 直接在这里工作即可，不必再开隔离工作树",
            git_worktree::ERROR_UNAVAILABLE
        )));
    }
    let resolver = state.fs_guard.read().await.thread_scope_resolver();
    let scope = resolver.resolve_async(thread_id).await;
    let ThreadScope::Local { root } = &*scope else {
        return Err(SecurityError::Validation(format!(
            "{}: 隔离工作树只支持绑定单个本地项目的对话",
            git_worktree::ERROR_UNAVAILABLE
        )));
    };
    let created = git_worktree::create(&state.user_root(), thread_id, root).await;
    // 建工作树会在用户仓库里加分支与 worktree 记录。
    crate::git_status::status_cache::invalidate(root);
    created.map(Json).map_err(to_security_error)
}

/// `POST /secure/worktree/finish` — 提交工作树改动并移除目录，返回分支与改动概要。
pub(crate) async fn worktree_finish(
    State(state): State<SecurityState>,
    Json(req): Json<WorktreeFinishRequest>,
) -> Result<Json<WorktreeFinished>, SecurityError> {
    // 沙箱槽位要复用，不能按一次性工作树删掉：只能经 `/secure/sandbox/release` 归还。
    if git_worktree::overlay(&req.scope_id).is_none() || git_worktree::sandbox::owns(&req.scope_id)
    {
        return Err(SecurityError::Validation(format!(
            "{}: 工作树不存在或已结束",
            git_worktree::ERROR_NOT_FOUND
        )));
    }
    state.terminal.kill_agent_thread(&req.scope_id).await;
    let finished = git_worktree::finish(&state.user_root(), &req.scope_id, &req.message).await;
    crate::git_status::status_cache::invalidate_all();
    finished.map(Json).map_err(to_security_error)
}
