//! `/secure/issue/session-origin` — sidecar 拼审批卡前问「这个会话是不是外部任务会话发起」。
//!
//! 只读、只用于展示（审批卡上的来源标注），不参与任何放行判定。判定在
//! [`crate::issues::exec_cap_origin`]：与执行封顶同一推导，Capped / 查不清 / 查询失败都标外部，
//! 只有 Free 不标。请求 `{thread_id?}`（sidecar 取 `fs_scope_thread_id()`），回包
//! `{external, issue_title?, issue_link?}`。

use super::super::{auth, SecurityState};
use crate::issues::exec_cap_origin::{origin_blocking, SessionOrigin};
use crate::security::error::SecurityError;
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use serde::Deserialize;
use std::path::PathBuf;

#[derive(Debug, Deserialize)]
pub(crate) struct SessionOriginRequest {
    #[serde(default)]
    thread_id: Option<String>,
}

/// 路由的可测部分：判定中断按外部（不带标题）。
pub(crate) async fn decide(user_root: PathBuf, thread_id: Option<String>) -> SessionOrigin {
    tokio::task::spawn_blocking(move || origin_blocking(&user_root, thread_id.as_deref()))
        .await
        .unwrap_or_else(|_| SessionOrigin::external_unknown())
}

/// `POST /secure/issue/session-origin`
pub(crate) async fn session_origin(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<SessionOriginRequest>,
) -> Result<Json<SessionOrigin>, SecurityError> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(SecurityError::Unauthorized(
            "issue session-origin requires sidecar token".into(),
        ));
    }
    Ok(Json(decide(state.user_root(), request.thread_id).await))
}
