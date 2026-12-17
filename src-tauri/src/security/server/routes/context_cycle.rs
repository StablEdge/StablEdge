//! 对话上下文周期快照的读取与提交（sidecar 在周期开始时生成 system 快照段，周期内复用）。
//!
//! 存储见 [`crate::storage::db::context_cycle`]。

use super::super::SecurityState;
use super::scoped_read::read_in_current_scope;
use crate::security::error::SecurityError;
use crate::storage::db::context_cycle::{self, CommitOutcome, ContextCycle};
#[cfg(test)]
use crate::storage::db::open_user_db;
use crate::storage::db::user_db_pool;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

const MAX_CYCLE_ID_LEN: usize = 64;
const MAX_SNAPSHOT_BYTES: usize = 512 * 1024;
const MAX_BASELINE_BYTES: usize = 64 * 1024;
const READ_TASK: &str = "context cycle read task";

#[derive(Debug, Deserialize)]
pub(crate) struct ContextCycleReadRequest {
    thread_id: String,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
pub(crate) struct ContextCyclePayload {
    cycle_id: String,
    #[serde(default)]
    anchor: String,
    snapshot: String,
    #[serde(default)]
    baseline: Map<String, Value>,
    started_at_ms: i64,
}

#[derive(Debug, Serialize)]
pub(crate) struct ContextCycleReadResponse {
    cycle: Option<ContextCyclePayload>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct ContextCycleCommitRequest {
    thread_id: String,
    #[serde(default)]
    expected_cycle_id: String,
    cycle: ContextCyclePayload,
}

#[derive(Debug, Serialize)]
pub(crate) struct ContextCycleCommitResponse {
    committed: bool,
    cycle_id: String,
}

fn validate_thread_id(thread_id: &str) -> Result<(), SecurityError> {
    if thread_id.trim().is_empty() {
        return Err(SecurityError::Validation("thread_id 不能为空".to_string()));
    }
    Ok(())
}

fn validate_anchor(anchor: &str) -> bool {
    anchor.is_empty()
        || (anchor.len() == 71
            && anchor.starts_with("sha256:")
            && anchor[7..].bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn to_stored(payload: &ContextCyclePayload) -> Result<ContextCycle, SecurityError> {
    let cycle_id = payload.cycle_id.trim();
    if cycle_id.is_empty() || cycle_id.len() > MAX_CYCLE_ID_LEN {
        return Err(SecurityError::Validation(format!(
            "cycle_id 必须为 1–{MAX_CYCLE_ID_LEN} 个字符"
        )));
    }
    if !validate_anchor(&payload.anchor) {
        return Err(SecurityError::Validation(
            "anchor 必须为空或合法 SHA-256 摘要".to_string(),
        ));
    }
    if payload.snapshot.len() > MAX_SNAPSHOT_BYTES {
        return Err(SecurityError::Validation(format!(
            "snapshot 超过 {MAX_SNAPSHOT_BYTES} 字节"
        )));
    }
    let baseline_json = serde_json::to_string(&payload.baseline).map_err(|error| {
        SecurityError::SandboxExecution(format!("encode context cycle baseline: {error}"))
    })?;
    if baseline_json.len() > MAX_BASELINE_BYTES {
        return Err(SecurityError::Validation(format!(
            "baseline 超过 {MAX_BASELINE_BYTES} 字节"
        )));
    }
    Ok(ContextCycle {
        cycle_id: cycle_id.to_string(),
        anchor: payload.anchor.clone(),
        snapshot: payload.snapshot.clone(),
        baseline_json,
        started_at_ms: payload.started_at_ms,
    })
}

fn from_stored(cycle: ContextCycle) -> ContextCyclePayload {
    ContextCyclePayload {
        cycle_id: cycle.cycle_id,
        anchor: cycle.anchor,
        snapshot: cycle.snapshot,
        baseline: serde_json::from_str(&cycle.baseline_json).unwrap_or_default(),
        started_at_ms: cycle.started_at_ms,
    }
}

fn db_error(what: &str, error: rusqlite::Error) -> SecurityError {
    SecurityError::SandboxExecution(format!("{what}: {error}"))
}

fn read(
    user_root: &std::path::Path,
    thread_id: &str,
) -> Result<ContextCycleReadResponse, SecurityError> {
    validate_thread_id(thread_id)?;
    // 每轮都读：连接从池里借（Q-286），成功才放回。
    let cycle = user_db_pool::checkout(user_root)
        .map_err(|error| db_error("open user.db", error))?
        .run(|conn| context_cycle::get(conn, thread_id))
        .map_err(|error| db_error("read context cycle", error))?;
    Ok(ContextCycleReadResponse {
        cycle: cycle.map(from_stored),
    })
}

fn commit(
    user_root: &std::path::Path,
    request: &ContextCycleCommitRequest,
) -> Result<ContextCycleCommitResponse, SecurityError> {
    validate_thread_id(&request.thread_id)?;
    let cycle = to_stored(&request.cycle)?;
    let outcome = user_db_pool::checkout(user_root)
        .map_err(|error| db_error("open user.db", error))?
        .run(|conn| {
            context_cycle::commit(
                conn,
                &request.thread_id,
                request.expected_cycle_id.trim(),
                &cycle,
            )
        })
        .map_err(|error| db_error("commit context cycle", error))?;
    match outcome {
        CommitOutcome::Committed => Ok(ContextCycleCommitResponse {
            committed: true,
            cycle_id: cycle.cycle_id,
        }),
        CommitOutcome::Conflict { stored_cycle_id } => Err(SecurityError::Conflict(format!(
            "context cycle CAS failed: expected {:?}, stored {:?}",
            request.expected_cycle_id, stored_cycle_id
        ))),
        CommitOutcome::ThreadMissing => Err(SecurityError::PathNotFound("thread".to_string())),
    }
}

pub(crate) async fn read_context_cycle(
    State(state): State<SecurityState>,
    Json(request): Json<ContextCycleReadRequest>,
) -> Result<Json<ContextCycleReadResponse>, SecurityError> {
    let result = read_in_current_scope(&state.account_scope, READ_TASK, move |root| {
        read(root, &request.thread_id)
    })
    .await?;
    Ok(Json(result))
}

pub(crate) async fn commit_context_cycle(
    State(state): State<SecurityState>,
    Json(request): Json<ContextCycleCommitRequest>,
) -> Result<Json<ContextCycleCommitResponse>, SecurityError> {
    let expected_scope = state.account_scope.snapshot();
    let _guard = state.conversations_index_lock.lock().await;
    let current_scope = state.account_scope.snapshot();
    if current_scope.principal_key != expected_scope.principal_key
        || current_scope.storage_tenant_key != expected_scope.storage_tenant_key
        || current_scope.storage_user_key != expected_scope.storage_user_key
    {
        return Err(SecurityError::SandboxExecution("SCOPE_STALE".into()));
    }
    let user_root = state.user_root();
    let result = tokio::task::spawn_blocking(move || commit(&user_root, &request))
        .await
        .map_err(|error| {
            SecurityError::SandboxExecution(format!("context cycle commit task: {error}"))
        })??;
    Ok(Json(result))
}

#[cfg(test)]
#[path = "context_cycle_tests.rs"]
mod tests;
