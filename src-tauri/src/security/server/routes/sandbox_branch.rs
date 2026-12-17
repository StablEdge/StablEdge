//! `/secure/sandbox/branch/*`、`/secure/sandbox/apply` — 主 Agent 的分支工作流（方案 §2.4.2）。
//!
//! 只认 `thread_id`（主对话）：任务分支按 `(thread_id, name)` 查，集成分支再加仓库；其他对话的分支一律
//! `unknown_branch`。`repo` 是相对执行根目录的仓库路径（执行根目录是多个仓库的父目录时用）。
//! `apply(commit=true)` 的用户确认在 sidecar 的审批卡里完成，这里不再二次确认。

use axum::{extract::State, Json};
use serde::Deserialize;

use super::super::SecurityState;
use super::sandbox::{origin_root, to_security_error};
use crate::git_worktree::sandbox::repo_scope::{self, Intent};
use crate::git_worktree::sandbox::{
    self, ApplyOptions, ApplyOutcome, BranchCreated, BranchDeleted, BranchList, BranchMergeOutcome,
};
use crate::security::error::SecurityError;

/// `repo` 换成池键；没传时为 `None`（不要求对话有执行根目录）。
async fn repo_key(
    state: &SecurityState,
    thread_id: &str,
    repo: Option<&str>,
) -> Result<Option<String>, SecurityError> {
    if repo.is_none_or(|r| r.trim().is_empty()) {
        return Ok(None);
    }
    let exec_root = origin_root(state, thread_id).await?;
    repo_scope::key_of(&exec_root, repo)
        .await
        .map_err(to_security_error)
}

#[derive(Deserialize)]
pub(crate) struct BranchCreateRequest {
    thread_id: String,
    branch: String,
    #[serde(default)]
    base: Option<String>,
    #[serde(default)]
    include_uncommitted: bool,
    #[serde(default)]
    repo: Option<String>,
    /// 设置里补充的影子仓库排除规则（只对非 git 项目生效）；不传时沿用上次的。
    #[serde(default)]
    excludes: Option<Vec<String>>,
}

#[derive(Deserialize)]
pub(crate) struct BranchNameRequest {
    thread_id: String,
    branch: String,
    #[serde(default)]
    strategy: String,
    /// 删集成分支且本对话有多条时指定仓库。
    #[serde(default)]
    repo: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct BranchThreadRequest {
    thread_id: String,
}

#[derive(Deserialize)]
pub(crate) struct ApplyRequest {
    thread_id: String,
    #[serde(default)]
    commit: bool,
    #[serde(default)]
    target_branch_override: bool,
    #[serde(default)]
    repo: Option<String>,
}

/// `POST /secure/sandbox/branch/create` — 记录分支并落 ref（不占槽位）；非 git 项目先刷新影子仓库快照。
pub(crate) async fn branch_create(
    State(state): State<SecurityState>,
    Json(req): Json<BranchCreateRequest>,
) -> Result<Json<BranchCreated>, SecurityError> {
    let thread_id = req.thread_id.trim();
    let root = origin_root(&state, thread_id).await?;
    let user_root = state.user_root();
    let resolved = repo_scope::resolve(
        &user_root,
        thread_id,
        &root,
        req.repo.as_deref(),
        Intent::Create,
    )
    .await
    .map_err(to_security_error)?;
    let created = sandbox::branch_create(
        &user_root,
        thread_id,
        &resolved.origin_root,
        &req.branch,
        req.base.as_deref(),
        req.include_uncommitted,
        req.excludes.as_deref(),
    )
    .await;
    sandbox::notify_branches_on_ok(thread_id, created)
        .map(Json)
        .map_err(to_security_error)
}

/// `POST /secure/sandbox/branch/list` — 本对话的分支、槽位状态与 diff_stat。
pub(crate) async fn branch_list(
    State(state): State<SecurityState>,
    Json(req): Json<BranchThreadRequest>,
) -> Result<Json<BranchList>, SecurityError> {
    sandbox::branch_list(&state.user_root(), req.thread_id.trim())
        .await
        .map(Json)
        .map_err(to_security_error)
}

/// `POST /secure/sandbox/branch/delete` — 丢弃分支、归还槽位。
pub(crate) async fn branch_delete(
    State(state): State<SecurityState>,
    Json(req): Json<BranchNameRequest>,
) -> Result<Json<BranchDeleted>, SecurityError> {
    let thread_id = req.thread_id.trim();
    let repo_key = repo_key(&state, thread_id, req.repo.as_deref()).await?;
    let deleted = sandbox::branch_delete(
        &state.user_root(),
        thread_id,
        &req.branch,
        repo_key.as_deref(),
    )
    .await;
    sandbox::notify_branches_on_ok(thread_id, deleted)
        .map(Json)
        .map_err(to_security_error)
}

/// `POST /secure/sandbox/branch/merge` — 合进集成分支；冲突时中止并返回冲突文件。
pub(crate) async fn branch_merge(
    State(state): State<SecurityState>,
    Json(req): Json<BranchNameRequest>,
) -> Result<Json<BranchMergeOutcome>, SecurityError> {
    let thread_id = req.thread_id.trim();
    crate::issues::gate::guard_merge(state.user_root(), thread_id, &req.branch)
        .await
        .map_err(SecurityError::Unauthorized)?;
    // 任务分支记着自己的起点目录与仓库：合进同一仓库的集成分支，不用执行根目录（可能是父目录）。
    origin_root(&state, thread_id).await?;
    let merged = sandbox::branch_merge(
        &state.user_root(),
        thread_id,
        None,
        &req.branch,
        &req.strategy,
    )
    .await;
    let merged = sandbox::notify_branches_on_ok(thread_id, merged).map_err(to_security_error)?;
    if let BranchMergeOutcome::Merged {
        name, integration, ..
    } = &merged
    {
        let delivered = crate::issues::links::Delivered {
            branches: vec![name.clone(), integration.clone()],
            commit: None,
        };
        crate::issues::links::record_async(state.user_root(), thread_id.to_owned(), delivered)
            .await;
    }
    Ok(Json(merged))
}

/// `POST /secure/sandbox/apply` — 集成分支的改动写进 `base_root`（默认不提交）。
///
/// `base_root` 必须在对话当前作用域内：对话换了项目时返回 `integration_out_of_scope`。
pub(crate) async fn apply(
    State(state): State<SecurityState>,
    Json(req): Json<ApplyRequest>,
) -> Result<Json<ApplyOutcome>, SecurityError> {
    let thread_id = req.thread_id.trim();
    if req.commit {
        crate::issues::gate::guard_merge(state.user_root(), thread_id, "apply")
            .await
            .map_err(SecurityError::Unauthorized)?;
    }
    let options = ApplyOptions {
        commit: req.commit,
        target_branch_override: req.target_branch_override,
        target_root: None,
        repo_key: repo_key(&state, thread_id, req.repo.as_deref()).await?,
        exec_root: origin_root(&state, thread_id).await.ok(),
    };
    let resolver = state.fs_guard.read().await.thread_scope_resolver();
    let scope = resolver.resolve_async(thread_id).await;
    let applied = sandbox::apply_in_scope(&state.user_root(), thread_id, &scope, options).await;
    let applied = sandbox::notify_branches_on_ok(thread_id, applied).map_err(to_security_error)?;
    if let ApplyOutcome::Applied {
        integration,
        commit: Some(commit),
        committed: true,
        ..
    } = &applied
    {
        let delivered = crate::issues::links::Delivered {
            branches: vec![integration.clone()],
            commit: Some(commit.clone()),
        };
        crate::issues::links::record_async(state.user_root(), thread_id.to_owned(), delivered)
            .await;
    }
    Ok(Json(applied))
}
