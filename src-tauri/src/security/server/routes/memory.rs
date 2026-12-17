//! `/secure/memory/*` — 长期记忆专用路由。
//!
//! 读、搜、取借连接池并发执行；append / update / forget 进单写队列逐个执行（`db.rs`、
//! `write_queue.rs`）；append 与 `duplicate` 的去重见 `dedup.rs`（Q-286）。

use super::super::{auth, SecurityState};
use crate::recall::generated_memory_contract::{
    MemoryEntry, MemoryKind, MemoryScope, MemorySource,
};
use crate::recall::memory::{MemoryChange, MemoryDraft, MemorySearchHit};
use crate::recall::memory_kind::parse_kind;
use crate::security::error::SecurityError;
use crate::security::memory::{
    read_memory, LayeredMemory, MEMORY_SCOPE_PROJECT, MEMORY_SCOPE_USER,
};
use crate::security::thread_scope::ProjectMemoryScope;
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

const MEMORY_THREAD_REQUIRED: &str = "MEMORY_THREAD_REQUIRED";
const MEMORY_THREAD_UNKNOWN: &str = "MEMORY_THREAD_UNKNOWN";
const MEMORY_PROJECT_UNAVAILABLE: &str = "MEMORY_PROJECT_UNAVAILABLE";
const MEMORY_APPROVAL_POLICY_VERSION: i64 = 2;
const MEMORY_APPROVAL_MAX_AGE_MS: i64 = 5 * 60 * 1000;

#[derive(Deserialize)]
struct MemoryApproval {
    receipt_id: String,
    decision_source: String,
    action: String,
    parent_thread_id: String,
    tool_call_id: String,
    params_sha256: String,
    issued_at_ms: i64,
    policy_version: i64,
}

impl MemoryApproval {
    fn audit_context(&self) -> crate::recall::memory::MemoryAuditContext<'_> {
        crate::recall::memory::MemoryAuditContext {
            approval_receipt_id: &self.receipt_id,
            decision_source: &self.decision_source,
            parent_thread_id: &self.parent_thread_id,
            tool_call_id: &self.tool_call_id,
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct MemoryReadRequest {
    scope: String,
    thread_id: String,
}

#[derive(Deserialize)]
pub(crate) struct MemorySearchRequest {
    scope: String,
    thread_id: String,
    query: String,
    limit: Option<usize>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    kind: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct MemoryGetRequest {
    id: String,
    thread_id: String,
}

#[derive(Deserialize)]
pub(crate) struct MemoryUpdateRequest {
    id: String,
    thread_id: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    title: Option<String>,
    text: String,
    #[serde(default)]
    tags: Vec<String>,
    expected_revision: i64,
    approval: MemoryApproval,
}

#[derive(Deserialize)]
pub(crate) struct MemoryForgetRequest {
    id: String,
    thread_id: String,
    expected_revision: i64,
    approval: MemoryApproval,
}

/// `unchanged: true`：update 的新内容与现状相同，没有写入，修订号不变。
#[derive(Serialize)]
pub(crate) struct RevisionedMemoryEntry {
    #[serde(flatten)]
    entry: MemoryEntry,
    revision: i64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    unchanged: bool,
}

async fn project_memory_scope(state: &SecurityState, thread_id: &str) -> ProjectMemoryScope {
    let resolver = {
        let guard = state.fs_guard.read().await;
        guard.thread_scope_resolver()
    };
    resolver.project_memory_scope_async(thread_id).await
}

async fn required_project_workspace(
    state: &SecurityState,
    thread_id: &str,
) -> Result<String, SecurityError> {
    required_project_workspace_from_scope(thread_id, project_memory_scope(state, thread_id).await)
}

fn required_project_workspace_from_scope(
    thread_id: &str,
    scope: ProjectMemoryScope,
) -> Result<String, SecurityError> {
    if thread_id.trim().is_empty() {
        return Err(SecurityError::Validation(format!(
            "{MEMORY_THREAD_REQUIRED}: project memory requires thread_id"
        )));
    }
    match scope {
        ProjectMemoryScope::Project { workspace_uuid } => Ok(workspace_uuid),
        ProjectMemoryScope::Global => Err(SecurityError::Validation(format!(
            "{MEMORY_PROJECT_UNAVAILABLE}: global thread has no project memory"
        ))),
        ProjectMemoryScope::Unknown => Err(SecurityError::Validation(format!(
            "{MEMORY_THREAD_UNKNOWN}: project memory requires a valid thread workspace binding"
        ))),
    }
}

async fn memory_workspace_for_scope(
    state: &SecurityState,
    scope: &str,
    thread_id: &str,
) -> Result<Option<String>, SecurityError> {
    match scope {
        MEMORY_SCOPE_USER => Ok(None),
        MEMORY_SCOPE_PROJECT => Ok(Some(required_project_workspace(state, thread_id).await?)),
        other => Err(SecurityError::Validation(format!(
            "Invalid memory scope: {other}"
        ))),
    }
}

async fn visible_project_workspace(state: &SecurityState, thread_id: &str) -> Option<String> {
    match project_memory_scope(state, thread_id).await {
        ProjectMemoryScope::Project { workspace_uuid } => Some(workspace_uuid),
        ProjectMemoryScope::Global | ProjectMemoryScope::Unknown => None,
    }
}

fn require_sidecar_token(state: &SecurityState, headers: &HeaderMap) -> Result<(), SecurityError> {
    check_sidecar_token(&state.security_token, headers)
}

/// 网关 token 层之外的第二道校验；拆出来按 token 字符串判，测试不用装配整个 `SecurityState`。
fn check_sidecar_token(token: &str, headers: &HeaderMap) -> Result<(), SecurityError> {
    if auth::token_matches(auth::supplied_token(headers), token) {
        Ok(())
    } else {
        Err(SecurityError::Unauthorized(
            "memory route requires sidecar token".into(),
        ))
    }
}

mod approval;
mod constants;
mod db;
mod dedup;
mod forget;
pub(crate) mod thread;
mod write_queue;
use approval::{memory_revision, validate_memory_approval, MemoryApprovalValidation};
use db::{run_memory_read, run_memory_write};
pub(crate) use dedup::{memory_append, memory_duplicate};
use forget::MemoryForgetResponse;

/// `POST /secure/memory/read`
pub(crate) async fn memory_read(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(req): Json<MemoryReadRequest>,
) -> Result<Json<LayeredMemory>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let project_uuid = memory_workspace_for_scope(&state, &req.scope, &req.thread_id).await?;
    let scope = req.scope;
    let memory = run_memory_read(&state, move |conn| {
        read_memory(conn, &scope, project_uuid.as_deref()).map_err(SecurityError::from)
    })
    .await?;
    Ok(Json(memory))
}

pub(crate) async fn memory_search(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(req): Json<MemorySearchRequest>,
) -> Result<Json<Vec<MemorySearchHit>>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let project_uuid = memory_workspace_for_scope(&state, &req.scope, &req.thread_id).await?;
    let log_scope = req.scope.clone();
    let query_chars = req.query.chars().count();
    let search_workspace = project_uuid.clone();
    let kind = parse_optional_kind(req.kind.as_deref())?;
    let hits = run_memory_read(&state, move |conn| {
        crate::recall::memory::search(
            conn,
            parse_scope(&req.scope)?,
            search_workspace.as_deref(),
            &req.query,
            req.limit.unwrap_or(10),
            &req.tags,
            kind,
        )
        .map_err(memory_error)
    })
    .await?;
    tracing::info!(
        event = "memory_search",
        scope = %log_scope,
        workspace_uuid = ?project_uuid,
        query_chars,
        hits = hits.len(),
        "structured memory search audit"
    );
    Ok(Json(hits))
}

pub(crate) async fn memory_get(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(req): Json<MemoryGetRequest>,
) -> Result<Json<Option<RevisionedMemoryEntry>>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let workspace = visible_project_workspace(&state, &req.thread_id).await;
    run_memory_read(&state, move |conn| {
        let Some(entry) = crate::recall::memory::get(conn, &req.id, workspace.as_deref())
            .map_err(memory_error)?
        else {
            return Ok(Json(None));
        };
        let revision = memory_revision(conn, &entry.id, workspace.as_deref())?;
        Ok(Json(revision.map(|revision| RevisionedMemoryEntry {
            entry,
            revision,
            unchanged: false,
        })))
    })
    .await
}

pub(crate) async fn memory_update(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(req): Json<MemoryUpdateRequest>,
) -> Result<Json<Option<RevisionedMemoryEntry>>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    validate_memory_approval(
        &req.approval,
        MemoryApprovalValidation {
            action: "update",
            thread_id: &req.thread_id,
            scope: "",
            memory_id: &req.id,
            expected_revision: req.expected_revision,
            kind: req.kind.as_deref().unwrap_or_default(),
            title: req.title.as_deref().unwrap_or_default(),
            text: &req.text,
            tags: &req.tags,
        },
    )?;
    let kind = parse_optional_kind(req.kind.as_deref())?;
    let workspace = visible_project_workspace(&state, &req.thread_id).await;
    run_memory_write(&state, move |conn| {
        let id = resolve_memory_id(conn, &req.id, workspace.as_deref())?;
        let change = MemoryChange {
            kind,
            title: req.title.as_deref(),
            text: &req.text,
            tags: &req.tags,
        };
        if let Some(current) = dedup::unchanged_update(conn, &id, workspace.as_deref(), &change)? {
            return Ok(Json(Some(current)));
        }
        match crate::recall::memory::update_approved_if_revision(
            conn,
            &id,
            workspace.as_deref(),
            req.expected_revision,
            change,
            req.approval.audit_context(),
        )
        .map_err(memory_error)?
        {
            crate::recall::memory::MutationResult::Applied { value, revision } => {
                Ok(Json(Some(RevisionedMemoryEntry {
                    entry: value,
                    revision,
                    unchanged: false,
                })))
            }
            crate::recall::memory::MutationResult::NotFound => Ok(Json(None)),
            crate::recall::memory::MutationResult::Conflict { actual_revision } => {
                Err(SecurityError::Conflict(format!(
                    "MEMORY_REVISION_CONFLICT: actual revision is {actual_revision}"
                )))
            }
        }
    })
    .await
}

pub(crate) async fn memory_forget(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(req): Json<MemoryForgetRequest>,
) -> Result<Json<MemoryForgetResponse>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    validate_memory_approval(
        &req.approval,
        MemoryApprovalValidation {
            action: "forget",
            thread_id: &req.thread_id,
            scope: "",
            memory_id: &req.id,
            expected_revision: req.expected_revision,
            kind: "",
            title: "",
            text: "",
            tags: &[],
        },
    )?;
    let workspace = visible_project_workspace(&state, &req.thread_id).await;
    run_memory_write(&state, move |conn| {
        let id = resolve_memory_id(conn, &req.id, workspace.as_deref())?;
        match crate::recall::memory::forget_approved_if_revision(
            conn,
            &id,
            workspace.as_deref(),
            req.expected_revision,
            req.approval.audit_context(),
        )
        .map_err(memory_error)?
        {
            crate::recall::memory::MutationResult::Applied { value, revision } => {
                Ok(Json(MemoryForgetResponse::applied(value, revision)))
            }
            crate::recall::memory::MutationResult::NotFound => {
                Ok(Json(MemoryForgetResponse::not_found(req.expected_revision)))
            }
            crate::recall::memory::MutationResult::Conflict { actual_revision } => {
                Err(SecurityError::Conflict(format!(
                    "MEMORY_REVISION_CONFLICT: actual revision is {actual_revision}"
                )))
            }
        }
    })
    .await
}

/// 目录里给模型的是短编号，修改和删除也接受；审批哈希仍按模型传来的原值计算。
fn resolve_memory_id(
    conn: &rusqlite::Connection,
    id: &str,
    workspace: Option<&str>,
) -> Result<String, SecurityError> {
    Ok(crate::recall::memory::get(conn, id, workspace)
        .map_err(memory_error)?
        .map_or_else(|| id.to_string(), |entry| entry.id))
}

fn parse_scope(scope: &str) -> Result<MemoryScope, SecurityError> {
    match scope {
        "user" => Ok(MemoryScope::User),
        "project" => Ok(MemoryScope::Project),
        other => Err(SecurityError::Validation(format!(
            "Invalid memory scope: {other}"
        ))),
    }
}

fn parse_optional_kind(kind: Option<&str>) -> Result<Option<MemoryKind>, SecurityError> {
    kind.filter(|value| !value.is_empty())
        .map(parse_kind)
        .transpose()
        .map_err(memory_error)
}

fn memory_error(error: String) -> SecurityError {
    SecurityError::Validation(error)
}

#[cfg(test)]
#[path = "memory/tests.rs"]
mod tests;
