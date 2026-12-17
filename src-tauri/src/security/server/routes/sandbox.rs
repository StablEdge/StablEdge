//! `/secure/sandbox/*` — 可操作子代理的沙箱池（见 [`crate::git_worktree::sandbox`]）。

use std::path::PathBuf;
use std::time::Duration;

use super::super::SecurityState;
use crate::git_worktree::sandbox::repo_scope::{self, Intent};
use crate::git_worktree::sandbox::{
    self, AcquireOutcome, SandboxCommitted, SandboxGc, SandboxList, SandboxReleased,
};
use crate::git_worktree::{self, WorktreeError};
use crate::security::error::SecurityError;
use crate::security::thread_scope::ThreadScope;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub(crate) struct SandboxAcquireRequest {
    thread_id: String,
    /// 本对话用 `branch_create` 建的分支短名（`integration` = 集成分支）；空 = 切一条新分支。
    #[serde(default)]
    branch: Option<String>,
    /// 沙箱落在哪个仓库（相对执行根目录）；不传时按 [`sandbox::repo_scope::resolve`] 推断。
    #[serde(default)]
    repo: Option<String>,
    #[serde(default)]
    ticket: Option<String>,
    /// 池满时最多等多久（毫秒），宿主另有上限（25 秒）；0 = 立即返回排队位置。
    #[serde(default)]
    wait_ms: u64,
}

#[derive(Deserialize)]
pub(crate) struct SandboxScopeRequest {
    scope_id: String,
    #[serde(default)]
    message: String,
    /// 归还时保留现场（held）。
    #[serde(default)]
    keep: bool,
}

#[derive(Deserialize)]
pub(crate) struct SandboxTicketRequest {
    ticket: String,
}

#[derive(Deserialize)]
pub(crate) struct SandboxThreadRequest {
    thread_id: String,
}

#[derive(Serialize)]
pub(crate) struct SandboxDequeued {
    ok: bool,
}

pub(super) fn to_security_error(error: WorktreeError) -> SecurityError {
    if error.code == git_worktree::ERROR_GIT_FAILED || error.code == sandbox::ERROR_STORE_FAILED {
        SecurityError::SandboxExecution(error.to_string())
    } else {
        SecurityError::Validation(error.to_string())
    }
}

/// 对话的执行根目录：绑定在 Fork / 用户分支工作树上的对话取工作树里的项目目录，
/// 否则取绑定的单个本地项目根。联调组、SSH、全局对话不行。
pub(super) async fn origin_root(
    state: &SecurityState,
    thread_id: &str,
) -> Result<PathBuf, SecurityError> {
    if thread_id.is_empty() || git_worktree::subagent_overlay(thread_id).is_some() {
        return Err(SecurityError::Validation(
            "thread_id must be a conversation thread".into(),
        ));
    }
    if let Some(session) = git_worktree::session(thread_id) {
        return Ok(session.project_root.clone());
    }
    let resolver = state.fs_guard.read().await.thread_scope_resolver();
    let scope = resolver.resolve_async(thread_id).await;
    let ThreadScope::Local { root } = &*scope else {
        return Err(SecurityError::Validation(format!(
            "{}: 沙箱只支持绑定单个本地项目的对话",
            git_worktree::ERROR_UNAVAILABLE
        )));
    };
    Ok(root.clone())
}

/// `POST /secure/sandbox/acquire` — 分配槽位并切到新分支；池满时长轮询，到点返回排队位置。
pub(crate) async fn sandbox_acquire(
    State(state): State<SecurityState>,
    Json(req): Json<SandboxAcquireRequest>,
) -> Result<Json<AcquireOutcome>, SecurityError> {
    let thread_id = req.thread_id.trim();
    let root = origin_root(&state, thread_id).await?;
    let user_root = state.user_root();
    let branch = req
        .branch
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty());
    let intent = branch.map_or(Intent::Create, Intent::Branch);
    let resolved = repo_scope::resolve(&user_root, thread_id, &root, req.repo.as_deref(), intent)
        .await
        .map_err(to_security_error)?;
    sandbox::acquire_scoped(
        &user_root,
        thread_id,
        &resolved,
        branch,
        req.ticket,
        Duration::from_millis(req.wait_ms),
    )
    .await
    .map(Json)
    .map_err(to_security_error)
}

/// `POST /secure/sandbox/dequeue` — 放弃排队位置。
pub(crate) async fn sandbox_dequeue(
    Json(req): Json<SandboxTicketRequest>,
) -> Json<SandboxDequeued> {
    sandbox::dequeue(req.ticket.trim());
    Json(SandboxDequeued { ok: true })
}

/// `POST /secure/sandbox/commit` — 提交改动，沙箱保留；成功后给相关任务记上分支关联。
pub(crate) async fn sandbox_commit(
    State(state): State<SecurityState>,
    Json(req): Json<SandboxScopeRequest>,
) -> Result<Json<SandboxCommitted>, SecurityError> {
    let committed = sandbox::commit(&req.scope_id, &req.message)
        .await
        .map_err(to_security_error)?;
    let delivered = crate::issues::links::Delivered {
        branches: vec![committed.branch.clone()],
        commit: None,
    };
    crate::issues::links::record_async(state.user_root(), req.scope_id.clone(), delivered).await;
    Ok(Json(committed))
}

/// `POST /secure/sandbox/release` — 结束该作用域的终端，提交改动并归还槽位。
pub(crate) async fn sandbox_release(
    State(state): State<SecurityState>,
    Json(req): Json<SandboxScopeRequest>,
) -> Result<Json<SandboxReleased>, SecurityError> {
    if !sandbox::owns(&req.scope_id) {
        return Err(SecurityError::Validation(format!(
            "{}: 沙箱不存在或已归还",
            git_worktree::ERROR_NOT_FOUND
        )));
    }
    state.terminal.kill_agent_thread(&req.scope_id).await;
    sandbox::release(&state.user_root(), &req.scope_id, req.keep, &req.message)
        .await
        .map(Json)
        .map_err(to_security_error)
}

/// `POST /secure/sandbox/list` — 对话所在仓库的槽位概况。
pub(crate) async fn sandbox_list(
    State(state): State<SecurityState>,
    Json(req): Json<SandboxThreadRequest>,
) -> Result<Json<SandboxList>, SecurityError> {
    let thread_id = req.thread_id.trim();
    let root = origin_root(&state, thread_id).await?;
    sandbox::list(&state.user_root(), thread_id, &root)
        .await
        .map(Json)
        .map_err(to_security_error)
}

/// `POST /secure/sandbox/gc` — 按回收规则清理磁盘。
pub(crate) async fn sandbox_gc(
    State(state): State<SecurityState>,
) -> Result<Json<SandboxGc>, SecurityError> {
    sandbox::gc(&state.user_root())
        .await
        .map(Json)
        .map_err(to_security_error)
}
