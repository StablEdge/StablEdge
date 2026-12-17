//! `POST /secure/recall/conversation/status`：`conversation(action="status")` 的宿主侧事实。
//!
//! 只读：逐个对话返回可见性、错误条报告（原样）、最近一轮中断记录、最近活动时间与 Agent
//! 常驻终端忙碌数。是否在跑、子代理、后台等待、待用户处理由 sidecar 在内存里补齐并给出
//! 最终 `state`。单个对话不可见不让整批失败，该条带 `code = CONVERSATION_NOT_VISIBLE`。
//! 可见对话另带清单进度、最后回复摘要与未收到回复的跨对话消息；整批与 get / search 同一期限，
//! 超时报 504 `RECALL_QUERY_TIMEOUT`。

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;

use crate::recall::conversation::{
    CONVERSATION_NOT_VISIBLE, RECALL_INDEX_UNAVAILABLE, RECALL_RESULT_LIMIT_EXCEEDED,
};
use crate::recall::conversation_status::{
    normalize_thread_ids, thread_status_facts, ThreadStatusFacts,
};
use crate::recall::query_deadline::{QueryDeadline, RECALL_QUERY_DEADLINE, RECALL_QUERY_TIMEOUT};
use crate::security::server::{auth, SecurityState};
use crate::storage::db::user_db_pool;
use crate::terminal::{TerminalOwner, TerminalSessionInfo, TerminalStatus};

const RECALL_SCOPE_DENIED: &str = "RECALL_SCOPE_DENIED";

type StatusHttpError = (StatusCode, Json<serde_json::Value>);

#[derive(Deserialize)]
pub(crate) struct ConversationStatusRequest {
    thread_ids: Vec<String>,
}

pub(crate) async fn conversation_status(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ConversationStatusRequest>,
) -> Result<Json<serde_json::Value>, StatusHttpError> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(error(
            StatusCode::UNAUTHORIZED,
            RECALL_SCOPE_DENIED,
            "invalid sidecar token",
        ));
    }
    let thread_ids = normalize_thread_ids(&request.thread_ids).map_err(status_error)?;
    let user_root = state.user_root();
    let mut facts = tokio::task::spawn_blocking(move || -> Result<_, String> {
        // 连接从 user_db_pool 借（Q-286），成功才放回。
        let conn = user_db_pool::checkout(&user_root)
            .map_err(|error| format!("{RECALL_INDEX_UNAVAILABLE}: {error}"))?;
        let deadline = QueryDeadline::arm(&conn, RECALL_QUERY_DEADLINE);
        let facts = thread_ids
            .iter()
            .map(|id| thread_status_facts(&conn, id))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|message| deadline.explain(message))?;
        // 先撤掉计时（停掉中断），连接回池后才不会被这次的期限误中断。
        drop(deadline);
        conn.release();
        Ok(facts)
    })
    .await
    .map_err(|join| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            RECALL_INDEX_UNAVAILABLE,
            &join.to_string(),
        )
    })?
    .map_err(status_error)?;
    attach_busy_shells(&mut facts, &state.terminal.list().await);
    Ok(Json(serde_json::json!({ "threads": facts })))
}

/// Agent 常驻终端里仍在运行、且属于该对话的会话数；用户终端不计。
fn attach_busy_shells(facts: &mut [ThreadStatusFacts], sessions: &[TerminalSessionInfo]) {
    for item in facts.iter_mut().filter(|item| item.visible) {
        item.shells_busy = sessions
            .iter()
            .filter(|session| {
                session.owner == TerminalOwner::Agent
                    && session.status == TerminalStatus::Running
                    && session.thread_id.as_deref() == Some(item.thread_id.as_str())
            })
            .count();
    }
}

fn status_error(message: String) -> StatusHttpError {
    let code = message
        .split_once(':')
        .map(|(code, _)| code)
        .unwrap_or(RECALL_INDEX_UNAVAILABLE);
    let status = if code == RECALL_RESULT_LIMIT_EXCEEDED {
        StatusCode::UNPROCESSABLE_ENTITY
    } else if code == CONVERSATION_NOT_VISIBLE {
        StatusCode::NOT_FOUND
    } else if code == RECALL_QUERY_TIMEOUT {
        StatusCode::GATEWAY_TIMEOUT
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    error(status, code, &message)
}

fn error(status: StatusCode, code: &str, message: &str) -> StatusHttpError {
    (
        status,
        Json(serde_json::json!({ "code": code, "message": message })),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::{TerminalKind, TerminalShellKind};

    fn facts(thread_id: &str, visible: bool) -> ThreadStatusFacts {
        ThreadStatusFacts {
            thread_id: thread_id.into(),
            visible,
            code: None,
            workspace_uuid: None,
            error: None,
            interrupt: None,
            last_activity_at_ms: None,
            shells_busy: 0,
            todo: None,
            last_reply: None,
            peer_replies: Vec::new(),
        }
    }

    fn session(owner: TerminalOwner, thread: &str, status: TerminalStatus) -> TerminalSessionInfo {
        TerminalSessionInfo {
            shell_id: format!("{thread}-{owner:?}-{status:?}"),
            owner,
            thread_id: Some(thread.into()),
            kind: TerminalKind::Local,
            shell: TerminalShellKind::PowerShell,
            status,
            command: String::new(),
            cwd: String::new(),
            created_at_ms: 0,
            exit_code: None,
            process_id: None,
            log_path: String::new(),
        }
    }

    #[test]
    fn counts_only_running_agent_shells_of_the_thread() {
        let mut items = vec![facts("a", true), facts("b", true), facts("hidden", false)];
        let sessions = vec![
            session(TerminalOwner::Agent, "a", TerminalStatus::Running),
            session(TerminalOwner::Agent, "a", TerminalStatus::Running),
            session(TerminalOwner::User, "a", TerminalStatus::Running),
            session(TerminalOwner::Agent, "b", TerminalStatus::Exited),
            session(TerminalOwner::Agent, "hidden", TerminalStatus::Running),
        ];
        attach_busy_shells(&mut items, &sessions);
        assert_eq!(
            items
                .iter()
                .map(|item| item.shells_busy)
                .collect::<Vec<_>>(),
            vec![2, 0, 0]
        );
    }

    #[test]
    fn request_takes_a_thread_id_list() {
        let request: ConversationStatusRequest =
            serde_json::from_value(serde_json::json!({ "thread_ids": ["a", "b"] })).unwrap();
        assert_eq!(request.thread_ids, vec!["a", "b"]);
    }

    #[test]
    fn limit_errors_map_to_unprocessable() {
        let (status, body) = status_error(format!("{RECALL_RESULT_LIMIT_EXCEEDED}: too many"));
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body.0["code"], RECALL_RESULT_LIMIT_EXCEEDED);
        let (status, _) = status_error("boom".into());
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        let (status, body) = status_error(format!("{RECALL_QUERY_TIMEOUT}: slow"));
        assert_eq!(status, StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(body.0["code"], RECALL_QUERY_TIMEOUT);
    }
}
