//! `/secure/team/task` — 办公室任务卡片的状态推进（`team.db`），只给 sidecar 用。
//!
//! 卡片按 thread 定位，跨对话读写不到；成员必须属于这条办公室对话的团队。界面只经命令读。

use super::super::{auth, SecurityState};
use crate::security::error::SecurityError;
use crate::team::codes::{TeamError, TEAM_TASK_MEMBER_BUSY, TEAM_TASK_STATE};
use crate::team::store;
use crate::team::tasks::{self, TaskProgressKind, TeamTask};
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum TeamTaskAction {
    List,
    Create {
        member_id: String,
        detail: String,
        worker_id: String,
    },
    Redispatch {
        task_id: String,
        #[serde(default)]
        note: String,
        worker_id: String,
    },
    Progress {
        task_id: String,
        kind: TaskProgressKind,
        #[serde(default)]
        text: String,
        #[serde(default)]
        peer: Option<String>,
    },
    Submit {
        task_id: String,
        ticked: bool,
        #[serde(default)]
        summary: String,
        #[serde(default)]
        files: Vec<String>,
    },
    Ask {
        task_id: String,
        question: String,
    },
    End {
        task_id: String,
        kind: TaskProgressKind,
        #[serde(default)]
        text: String,
    },
    Review {
        task_id: String,
        accept: bool,
        #[serde(default)]
        reason: String,
    },
    InterruptRunning,
}

#[derive(Debug, Deserialize)]
pub(crate) struct TeamTaskRequest {
    thread_id: String,
    #[serde(flatten)]
    action: TeamTaskAction,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct TeamTaskResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    task: Option<TeamTask>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tasks: Option<Vec<TeamTask>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    interrupted: Option<usize>,
}

fn security_error(error: TeamError) -> SecurityError {
    let message = format!("{}: {}", error.code, error.message);
    if error.code == TEAM_TASK_STATE || error.code == TEAM_TASK_MEMBER_BUSY {
        SecurityError::Conflict(message)
    } else {
        SecurityError::Validation(message)
    }
}

fn one(task: TeamTask) -> TeamTaskResponse {
    TeamTaskResponse {
        task: Some(task),
        ..Default::default()
    }
}

fn handle(
    conn: &rusqlite::Connection,
    request: TeamTaskRequest,
) -> Result<TeamTaskResponse, TeamError> {
    let thread = request.thread_id.trim();
    let now = store::now_ms();
    Ok(match request.action {
        TeamTaskAction::List => TeamTaskResponse {
            tasks: Some(tasks::list_tasks(conn, thread)?),
            ..Default::default()
        },
        TeamTaskAction::Create {
            member_id,
            detail,
            worker_id,
        } => one(tasks::create_task(
            conn,
            thread,
            member_id.trim(),
            &detail,
            &worker_id,
            now,
        )?),
        TeamTaskAction::Redispatch {
            task_id,
            note,
            worker_id,
        } => one(tasks::redispatch_task(
            conn, thread, &task_id, &note, &worker_id, now,
        )?),
        TeamTaskAction::Progress {
            task_id,
            kind,
            text,
            peer,
        } => one(tasks::record_progress(
            conn,
            thread,
            &task_id,
            kind,
            &text,
            peer.as_deref(),
            now,
        )?),
        TeamTaskAction::Submit {
            task_id,
            ticked,
            summary,
            files,
        } => one(tasks::submit_task(
            conn, thread, &task_id, ticked, &summary, files, now,
        )?),
        TeamTaskAction::Ask { task_id, question } => {
            one(tasks::ask_on_task(conn, thread, &task_id, &question, now)?)
        }
        TeamTaskAction::End {
            task_id,
            kind,
            text,
        } => one(tasks::end_task(conn, thread, &task_id, kind, &text, now)?),
        TeamTaskAction::Review {
            task_id,
            accept,
            reason,
        } => one(tasks::review_task(
            conn, thread, &task_id, accept, &reason, now,
        )?),
        TeamTaskAction::InterruptRunning => TeamTaskResponse {
            interrupted: Some(tasks::interrupt_running(conn, thread, now)?),
            ..Default::default()
        },
    })
}

/// `POST /secure/team/task`
pub(crate) async fn team_task(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<TeamTaskRequest>,
) -> Result<Json<TeamTaskResponse>, SecurityError> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(SecurityError::Unauthorized(
            "team task requires sidecar token".into(),
        ));
    }
    let user_root = state.user_root();
    let response = tokio::task::spawn_blocking(move || {
        let conn = store::open(&user_root).map_err(SecurityError::Validation)?;
        handle(&conn, request).map_err(security_error)
    })
    .await
    .map_err(|error| SecurityError::SandboxExecution(format!("team task task: {error}")))??;
    Ok(Json(response))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_dispatches_on_action() {
        let raw = r#"{"thread_id":"t","action":"submit","task_id":"k","ticked":false}"#;
        let request: TeamTaskRequest = serde_json::from_str(raw).unwrap();
        assert!(matches!(
            request.action,
            TeamTaskAction::Submit { ticked: false, ref summary, .. } if summary.is_empty()
        ));
        let raw =
            r#"{"thread_id":"t","action":"progress","task_id":"k","kind":"steer","text":"x"}"#;
        let request: TeamTaskRequest = serde_json::from_str(raw).unwrap();
        assert!(matches!(
            request.action,
            TeamTaskAction::Progress {
                kind: TaskProgressKind::Steer,
                peer: None,
                ..
            }
        ));
        let raw = r#"{"thread_id":"t","action":"progress","task_id":"k","kind":"consult_reply","text":"x","peer":"r2"}"#;
        let request: TeamTaskRequest = serde_json::from_str(raw).unwrap();
        assert!(matches!(
            request.action,
            TeamTaskAction::Progress {
                kind: TaskProgressKind::ConsultReply,
                peer: Some(ref peer),
                ..
            } if peer == "r2"
        ));
        let raw = r#"{"thread_id":"t","action":"delete_all"}"#;
        assert!(serde_json::from_str::<TeamTaskRequest>(raw).is_err());
    }
}
