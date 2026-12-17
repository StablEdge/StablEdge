//! `/secure/path/classify` 与 `/secure/path/grant` — 路径三层决策与会话授权。

use super::super::extractors::resolve_path_with_thread;
use super::super::SecurityState;
use crate::security::error::SecurityError;
use crate::security::fs_guard::PathDecision;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub(crate) struct PathClassifyRequest {
    path: String,
    thread_id: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct PathClassifyResponse {
    decision: String,
    resolved_path: String,
}

#[derive(Deserialize)]
pub(crate) struct PathGrantRequest {
    path: String,
}

/// `POST /secure/path/classify` — 查询路径决策（不写盘）。
pub(crate) async fn path_classify(
    State(state): State<SecurityState>,
    Json(req): Json<PathClassifyRequest>,
) -> Result<Json<PathClassifyResponse>, SecurityError> {
    let resolved = resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    let thread_id = req.thread_id.as_deref();
    let guard = state.fs_guard.read().await;
    let decision = if req.path.contains("..") {
        PathDecision::Deny
    } else {
        let target = std::path::PathBuf::from(&resolved);
        if target.exists() {
            guard.classify_resolved_path_for_thread(
                &target
                    .canonicalize()
                    .map_err(|_| SecurityError::PathNotFound(resolved.clone()))?,
                thread_id,
            )
        } else if let Some(parent) = target.parent() {
            if parent.exists() {
                guard.classify_resolved_path_for_thread(
                    &parent
                        .canonicalize()
                        .map_err(|_| SecurityError::PathNotFound(resolved.clone()))?,
                    thread_id,
                )
            } else {
                guard.classify_resolved_path_for_thread(&guard.cwd_for_thread(thread_id), thread_id)
            }
        } else {
            guard.classify_resolved_path_for_thread(&guard.cwd_for_thread(thread_id), thread_id)
        }
    };
    let decision_str = match decision {
        PathDecision::Allow => "allow",
        PathDecision::Deny => "deny",
        PathDecision::Ask => "ask",
    };
    Ok(Json(PathClassifyResponse {
        decision: decision_str.to_string(),
        resolved_path: resolved,
    }))
}

/// `POST /secure/path/grant` — 会话授权灰区目录。
pub(crate) async fn path_grant(
    State(state): State<SecurityState>,
    Json(req): Json<PathGrantRequest>,
) -> Result<Json<serde_json::Value>, SecurityError> {
    let path = std::path::PathBuf::from(&req.path);
    let mut guard = state.fs_guard.write().await;
    guard.grant_session_path(path);
    Ok(Json(serde_json::json!({ "success": true })))
}
