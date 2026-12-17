//! `/secure/memory/thread/*` — 会话级记忆（scope `thread`）。
//!
//! 只影响请求里的这一个对话，不要求长期记忆的审批回执；对话必须是宿主认得的对话，
//! 条目按 `thread_id` 隔离，别的对话读不到也改不到。

use super::{project_memory_scope, require_sidecar_token, MEMORY_THREAD_REQUIRED};
use super::{run_memory_read, run_memory_write};
use super::{SecurityState, MEMORY_THREAD_UNKNOWN};
use crate::recall::thread_memory::{
    self, ThreadMemoryChange, ThreadMemoryEntry, THREAD_MEMORY_REVISION_CONFLICT,
};
use crate::security::error::SecurityError;
use crate::security::thread_scope::ProjectMemoryScope;
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub(crate) struct ThreadMemoryListRequest {
    thread_id: String,
}

#[derive(Deserialize)]
pub(crate) struct ThreadMemoryAppendRequest {
    thread_id: String,
    text: String,
}

#[derive(Deserialize)]
pub(crate) struct ThreadMemoryUpdateRequest {
    thread_id: String,
    id: String,
    text: String,
    expected_revision: i64,
}

#[derive(Deserialize)]
pub(crate) struct ThreadMemoryForgetRequest {
    thread_id: String,
    id: String,
    expected_revision: i64,
}

#[derive(Serialize)]
pub(crate) struct ThreadMemoryListResponse {
    entries: Vec<ThreadMemoryEntry>,
}

#[derive(Serialize)]
pub(crate) struct ThreadMemoryAppendResponse {
    success: bool,
    entry: ThreadMemoryEntry,
}

/// 与长期记忆的 forget 回执同形：`entry` 带范围，卡片据此显示「本对话记忆」。
#[derive(Serialize)]
pub(crate) struct ThreadMemoryForgetResponse {
    success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    entry: Option<ThreadMemoryEntry>,
}

/// 只认宿主有记录的对话：空 id 或不认识的对话不落库，免得留下删不掉的孤儿条目。
async fn known_thread(state: &SecurityState, thread_id: &str) -> Result<String, SecurityError> {
    let thread_id = thread_id.trim();
    if thread_id.is_empty() {
        return Err(SecurityError::Validation(format!(
            "{MEMORY_THREAD_REQUIRED}: thread memory requires thread_id"
        )));
    }
    match project_memory_scope(state, thread_id).await {
        ProjectMemoryScope::Unknown => Err(SecurityError::Validation(format!(
            "{MEMORY_THREAD_UNKNOWN}: thread memory requires a known conversation"
        ))),
        ProjectMemoryScope::Project { .. } | ProjectMemoryScope::Global => {
            Ok(thread_id.to_string())
        }
    }
}

fn conflict(actual_revision: i64) -> SecurityError {
    SecurityError::Conflict(format!(
        "{THREAD_MEMORY_REVISION_CONFLICT}: actual revision is {actual_revision}"
    ))
}

/// `POST /secure/memory/thread/list`
pub(crate) async fn thread_memory_list(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(req): Json<ThreadMemoryListRequest>,
) -> Result<Json<ThreadMemoryListResponse>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let thread_id = known_thread(&state, &req.thread_id).await?;
    run_memory_read(&state, move |conn| {
        let entries = thread_memory::list(conn, &thread_id).map_err(SecurityError::Validation)?;
        Ok(Json(ThreadMemoryListResponse { entries }))
    })
    .await
}

/// `POST /secure/memory/thread/append`
pub(crate) async fn thread_memory_append(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(req): Json<ThreadMemoryAppendRequest>,
) -> Result<Json<ThreadMemoryAppendResponse>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let thread_id = known_thread(&state, &req.thread_id).await?;
    run_memory_write(&state, move |conn| {
        let entry = thread_memory::append(conn, &thread_id, &req.text)
            .map_err(SecurityError::Validation)?;
        thread_memory::notify_changed(&thread_id);
        Ok(Json(ThreadMemoryAppendResponse {
            success: true,
            entry,
        }))
    })
    .await
}

/// `POST /secure/memory/thread/update`：没找到返回 `null`。
pub(crate) async fn thread_memory_update(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(req): Json<ThreadMemoryUpdateRequest>,
) -> Result<Json<Option<ThreadMemoryEntry>>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let thread_id = known_thread(&state, &req.thread_id).await?;
    run_memory_write(&state, move |conn| {
        match thread_memory::update(conn, &thread_id, &req.id, req.expected_revision, &req.text)
            .map_err(SecurityError::Validation)?
        {
            ThreadMemoryChange::Applied(entry) => {
                thread_memory::notify_changed(&thread_id);
                Ok(Json(Some(entry)))
            }
            ThreadMemoryChange::NotFound => Ok(Json(None)),
            ThreadMemoryChange::Conflict { actual_revision } => Err(conflict(actual_revision)),
        }
    })
    .await
}

/// `POST /secure/memory/thread/forget`
pub(crate) async fn thread_memory_forget(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(req): Json<ThreadMemoryForgetRequest>,
) -> Result<Json<ThreadMemoryForgetResponse>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let thread_id = known_thread(&state, &req.thread_id).await?;
    run_memory_write(&state, move |conn| {
        match thread_memory::forget(conn, &thread_id, &req.id, req.expected_revision)
            .map_err(SecurityError::Validation)?
        {
            ThreadMemoryChange::Applied(entry) => {
                thread_memory::notify_changed(&thread_id);
                Ok(Json(ThreadMemoryForgetResponse {
                    success: true,
                    entry: Some(entry),
                }))
            }
            ThreadMemoryChange::NotFound => Ok(Json(ThreadMemoryForgetResponse {
                success: false,
                entry: None,
            })),
            ThreadMemoryChange::Conflict { actual_revision } => Err(conflict(actual_revision)),
        }
    })
    .await
}
