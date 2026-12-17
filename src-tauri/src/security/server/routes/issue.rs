//! `/secure/issue` — Agent 读写派给自己会话的任务（`issues.db`），只给 sidecar 用。
//!
//! `thread_id` 由 sidecar 按当前作用域填写，宿主再沿归属链（工作树作用域 → 子代理 → 父对话）
//! 解析出「自己」是哪些会话。动作里没有删除、改验收人、改授权：这些只能本人经宿主命令做，
//! 所以 peer 消息或外部文本经 Agent 转述也扩大不了授权。
//!
//! `create`（Q98）只把待办放进「待接入」，不建任务、不签授权；本人接入时才签。没有档位字段。

use super::super::{auth, SecurityState};
use crate::issues::agent::{self, ReportedActivity};
use crate::issues::codes::{IssueError, ISSUE_STATE};
use crate::issues::gate::{owner_chain, HostParents};
use crate::issues::intake::agent_types::{
    AgentTodoInput, AgentTodoReceipt, IntakeAssignee, RejectedTodo,
};
use crate::issues::intake::{agent as agent_todo, runtime as intake_runtime};
use crate::issues::mandate::Policy;
use crate::issues::model::{IssueHistoryEntry, IssueRecord, ReviewerKind};
use crate::issues::{agent_history, events, service, store, untrusted};
use crate::security::error::SecurityError;
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(crate) enum IssueAction {
    ListMine,
    Get {
        issue_id: String,
    },
    ReportStatus {
        issue_id: String,
        status: ReportedActivity,
        #[serde(default)]
        text: String,
    },
    Note {
        issue_id: String,
        text: String,
    },
    Ask {
        issue_id: String,
        question: String,
    },
    Submit {
        issue_id: String,
        #[serde(default)]
        summary: String,
    },
    Review {
        issue_id: String,
        accept: bool,
        #[serde(default)]
        reason: String,
    },
    /// 新建待办：进待接入，等本人决定。负责人 / 验收人只是建议。
    Create {
        title: String,
        #[serde(default)]
        description: String,
        #[serde(default)]
        acceptance: String,
        #[serde(default)]
        priority: Option<i32>,
        #[serde(default)]
        due_at: Option<i64>,
        #[serde(default)]
        assignee: Option<IntakeAssignee>,
        #[serde(default)]
        assignee_thread_id: Option<String>,
        #[serde(default)]
        reviewer: Option<ReviewerKind>,
        #[serde(default)]
        reviewer_thread_id: Option<String>,
        /// Q307：`builtin` 或 `平台:仓库 / 空间`；宿主校验，不传跟随父任务。
        #[serde(default)]
        sync_to: Option<String>,
    },
}

#[derive(Debug, Deserialize)]
pub(crate) struct IssueRequest {
    thread_id: String,
    #[serde(flatten)]
    action: IssueAction,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct IssueResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    issue: Option<IssueRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    issues: Option<Vec<IssueRecord>>,
    /// `create` 的回执。
    #[serde(skip_serializing_if = "Option::is_none")]
    todo: Option<AgentTodoReceipt>,
    /// 本对话新建过、被本人拒绝的待办（`list_mine` 带上），避免重复新建。
    #[serde(skip_serializing_if = "Option::is_none")]
    rejected_todos: Option<Vec<RejectedTodo>>,
    /// `get` 带上的最近几条历史（新的在前），见 [`agent_history`]；出口处理在 [`shield_response`]。
    #[serde(skip_serializing_if = "Option::is_none")]
    history: Option<Vec<IssueHistoryEntry>>,
}

fn security_error(error: IssueError) -> SecurityError {
    let message = format!("{}: {}", error.code, error.message);
    if error.code == ISSUE_STATE {
        SecurityError::Conflict(message)
    } else {
        SecurityError::Validation(message)
    }
}

fn one(issue: IssueRecord) -> IssueResponse {
    IssueResponse {
        issue: Some(issue),
        ..Default::default()
    }
}

/// Agent 出口（Q315）：返回里外部来源的标题 / 描述 / 验收标准包进不可信边界（get / list_mine
/// 与其余返回任务的动作一样）；库里和界面仍是原文。`get` 带的历史按同一个来源判定处理。
pub(crate) fn shield_response(conn: &rusqlite::Connection, response: &mut IssueResponse) {
    if let (Some(issue), Some(history)) = (&response.issue, response.history.as_mut()) {
        agent_history::shield(history, untrusted::source_external(conn, &issue.id));
    }
    let records = response
        .issue
        .iter_mut()
        .chain(response.issues.iter_mut().flatten());
    for issue in records {
        let external = untrusted::source_external(conn, &issue.id);
        untrusted::shield_record(issue, external);
    }
}

fn create_todo(
    conn: &mut rusqlite::Connection,
    user_db: Option<&rusqlite::Connection>,
    threads: &[String],
    input: AgentTodoInput,
    now: i64,
) -> Result<IssueResponse, IssueError> {
    let user_db = user_db.ok_or_else(|| {
        IssueError::new(
            crate::issues::codes::ISSUE_STORE_FAILED,
            "对话库打不开，暂时不能新建待办",
        )
    })?;
    let receipt = agent_todo::create(conn, user_db, threads, &input, &Policy::current(), now)?;
    Ok(IssueResponse {
        todo: Some(receipt),
        ..Default::default()
    })
}

pub(crate) fn handle(
    conn: &mut rusqlite::Connection,
    user_db: Option<&rusqlite::Connection>,
    threads: &[String],
    action: IssueAction,
) -> Result<IssueResponse, IssueError> {
    let now = store::now_ms();
    Ok(match action {
        IssueAction::ListMine => IssueResponse {
            issues: Some(agent::list_mine(conn, threads, now)?),
            rejected_todos: Some(agent_todo::rejected_for(conn, threads)?),
            ..Default::default()
        },
        IssueAction::Create {
            title,
            description,
            acceptance,
            priority,
            due_at,
            assignee,
            assignee_thread_id,
            reviewer,
            reviewer_thread_id,
            sync_to,
        } => create_todo(
            conn,
            user_db,
            threads,
            AgentTodoInput {
                title,
                description,
                acceptance,
                priority,
                due_at,
                assignee,
                assignee_thread_id,
                reviewer,
                reviewer_thread_id,
                sync_to,
            },
            now,
        )?,
        IssueAction::Get { issue_id } => {
            // 先过归属判定，再读历史：别人的任务连历史也不碰。
            let issue = agent::get(conn, threads, &issue_id, now)?;
            IssueResponse {
                history: Some(agent_history::recent(conn, &issue.id)?),
                ..one(issue)
            }
        }
        IssueAction::ReportStatus {
            issue_id,
            status,
            text,
        } => one(agent::report(conn, threads, &issue_id, status, &text, now)?),
        IssueAction::Note { issue_id, text } => {
            one(agent::note(conn, threads, &issue_id, &text, now)?)
        }
        IssueAction::Ask { issue_id, question } => {
            one(agent::ask(conn, threads, &issue_id, &question, now)?)
        }
        IssueAction::Submit { issue_id, summary } => {
            one(agent::submit(conn, threads, &issue_id, &summary, now)?)
        }
        IssueAction::Review {
            issue_id,
            accept,
            reason,
        } => one(agent::review(
            conn,
            threads,
            &issue_id,
            accept,
            &reason,
            &Policy::current(),
            now,
        )?),
    })
}

/// `POST /secure/issue`
pub(crate) async fn issue(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<IssueRequest>,
) -> Result<Json<IssueResponse>, SecurityError> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(SecurityError::Unauthorized(
            "issue requires sidecar token".into(),
        ));
    }
    let user_root = state.user_root();
    let response = tokio::task::spawn_blocking(move || {
        let thread = request.thread_id.trim().to_owned();
        if thread.is_empty() {
            return Err(SecurityError::Validation("issue requires thread_id".into()));
        }
        crate::storage::db::user_db_pool::with_optional_user_db(&user_root, |user_db| {
            let threads = owner_chain(&thread, &HostParents { user_db });
            let mut conn = service::open(&user_root).map_err(SecurityError::Validation)?;
            let mut response =
                handle(&mut conn, user_db, &threads, request.action).map_err(security_error)?;
            shield_response(&conn, &mut response);
            Ok(response)
        })
    })
    .await
    .map_err(|error| SecurityError::SandboxExecution(format!("issue task: {error}")))??;
    if let Some(todo) = &response.todo {
        intake_runtime::announce(Some(&todo.intake_id));
    }
    if let Some(issue) = &response.issue {
        events::changed(&issue.id);
        if let Some(reviewer) = &issue.reviewer_thread_id {
            events::delivery(reviewer);
        }
        if let Some(assignee) = &issue.assignee_thread_id {
            events::delivery(assignee);
        }
    }
    Ok(Json(response))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_dispatches_on_action_and_has_no_mandate_actions() {
        let raw = r#"{"thread_id":"t","action":"report_status","issue_id":"k","status":"blocked"}"#;
        let request: IssueRequest = serde_json::from_str(raw).unwrap();
        assert!(matches!(
            request.action,
            IssueAction::ReportStatus {
                status: ReportedActivity::Blocked,
                ref text,
                ..
            } if text.is_empty()
        ));
        for forbidden in [
            r#"{"thread_id":"t","action":"delete","issue_id":"k"}"#,
            r#"{"thread_id":"t","action":"grant","issue_id":"k","max_tier":"merge"}"#,
            r#"{"thread_id":"t","action":"set_reviewer","issue_id":"k"}"#,
            r#"{"thread_id":"t","action":"report_status","issue_id":"k","status":"submitted"}"#,
            r#"{"thread_id":"t","action":"create","title":"x","assignee":"someone"}"#,
            r#"{"thread_id":"t","action":"create"}"#,
        ] {
            assert!(
                serde_json::from_str::<IssueRequest>(forbidden).is_err(),
                "{forbidden}"
            );
        }
    }

    #[test]
    fn create_parses_suggested_assignee_and_ignores_tier() {
        let raw = r#"{"thread_id":"t","action":"create","title":"补测试",
            "assignee":"existingThread","assignee_thread_id":"x","reviewer":"agent",
            "reviewer_thread_id":"y","priority":2,"max_tier":"merge"}"#;
        let request: IssueRequest = serde_json::from_str(raw).unwrap();
        let IssueAction::Create {
            title,
            assignee,
            assignee_thread_id,
            reviewer,
            priority,
            ..
        } = request.action
        else {
            panic!("应解析为 create");
        };
        assert_eq!(title, "补测试");
        assert_eq!(assignee, Some(IntakeAssignee::ExistingThread));
        assert_eq!(assignee_thread_id.as_deref(), Some("x"));
        assert_eq!(reviewer, Some(ReviewerKind::Agent));
        assert_eq!(priority, Some(2));
        let minimal = r#"{"thread_id":"t","action":"create","title":"x"}"#;
        let request: IssueRequest = serde_json::from_str(minimal).unwrap();
        assert!(matches!(
            request.action,
            IssueAction::Create { assignee: None, .. }
        ));
    }
}
