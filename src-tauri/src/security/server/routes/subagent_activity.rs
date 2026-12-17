//! `/secure/subagent-activity/{register,unregister}` — sidecar 上报运行中的 `direct` / 只读子代理，
//! 让状态栏切换分支前的二次确认能看到它们（[`crate::git_ops::activity_registry`]）。
//!
//! 执行根由宿主按主对话解析（会话工作树优先，否则对话绑定的本地根），不信任 sidecar 传路径。

use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

use super::super::SecurityState;
use crate::git_ops::activity_registry;
use crate::security::error::SecurityError;

/// worker id 只允许这些字符，长度上限防滥用。
const WORKER_ID_MAX_CHARS: usize = 128;

#[derive(Deserialize)]
pub(crate) struct ActivityRequest {
    worker_id: String,
    #[serde(default)]
    thread_id: String,
}

#[derive(Serialize)]
pub(crate) struct ActivityAck {
    ok: bool,
}

fn checked_worker(worker_id: &str) -> Result<&str, SecurityError> {
    let id = worker_id.trim();
    let valid = !id.is_empty()
        && id.chars().count() <= WORKER_ID_MAX_CHARS
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':' | '.'));
    if valid {
        Ok(id)
    } else {
        Err(SecurityError::Validation("worker_id is invalid".into()))
    }
}

/// `POST /secure/subagent-activity/register`
pub(crate) async fn register(
    State(state): State<SecurityState>,
    Json(req): Json<ActivityRequest>,
) -> Result<Json<ActivityAck>, SecurityError> {
    let worker_id = checked_worker(&req.worker_id)?;
    let thread_id = req.thread_id.trim();
    if thread_id.is_empty() {
        return Err(SecurityError::Validation("thread_id is required".into()));
    }
    let roots = match crate::git_worktree::session(thread_id) {
        Some(session) => vec![session.project_root.clone()],
        None => {
            let resolver = state.fs_guard.read().await.thread_scope_resolver();
            resolver.resolve_async(thread_id).await.local_roots()
        }
    };
    let ok = roots.is_empty() || activity_registry::register(worker_id, thread_id, roots);
    Ok(Json(ActivityAck { ok }))
}

/// `POST /secure/subagent-activity/unregister`
pub(crate) async fn unregister(
    Json(req): Json<ActivityRequest>,
) -> Result<Json<ActivityAck>, SecurityError> {
    let worker_id = checked_worker(&req.worker_id)?;
    Ok(Json(ActivityAck {
        ok: activity_registry::unregister(worker_id),
    }))
}
