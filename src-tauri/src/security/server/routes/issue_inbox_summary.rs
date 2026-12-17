//! `/secure/issue/inbox/summary` — Agent 待办计数（0.4.7 P7），只给 sidecar 的 head `inbox` 键用：
//! 回 `{pending_accept, overdue}` 两个数，不带条目内容。
//!
//! 外部任务的会话（含查不清）一律拒绝（`ISSUE_AGENT_INBOX_DENIED`），与 `/secure/issue/inbox` 同口径。

use super::super::{auth, SecurityState};
use super::issue_inbox::security_error;
use crate::issues::agent_inbox_summary::{guard_local_session, summary, InboxSummary};
use crate::issues::constants::AGENT_INBOX_DENIED_MESSAGE;
use crate::issues::{service, store};
use crate::security::error::SecurityError;
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub(crate) struct SummaryRequest {
    thread_id: String,
}

/// `POST /secure/issue/inbox/summary`
pub(crate) async fn inbox_summary(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<SummaryRequest>,
) -> Result<Json<InboxSummary>, SecurityError> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(SecurityError::Unauthorized(
            "issue inbox summary requires sidecar token".into(),
        ));
    }
    let thread = request.thread_id.trim().to_owned();
    if thread.is_empty() {
        return Err(SecurityError::Validation(
            "issue inbox summary requires thread_id".into(),
        ));
    }
    let user_root = state.user_root();
    let found = tokio::task::spawn_blocking(move || {
        guard_local_session(&user_root, &thread, AGENT_INBOX_DENIED_MESSAGE)
            .map_err(security_error)?;
        let conn = service::open(&user_root).map_err(SecurityError::Validation)?;
        summary(&conn, store::now_ms()).map_err(security_error)
    })
    .await
    .map_err(|error| {
        SecurityError::SandboxExecution(format!("issue inbox summary task: {error}"))
    })??;
    Ok(Json(found))
}
