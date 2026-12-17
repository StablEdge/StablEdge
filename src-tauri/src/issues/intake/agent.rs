//! Agent 新建待办（Q98）：对话里的 Agent 用 issue 工具的 `create` 动作提一条待办，先进「待接入」，
//! 本人点「接入」才进任务板（见 [`super::agent_accept`]），点「拒绝」会通知来源对话。
//!
//! - 来源对话由宿主按调用方归属链解析（取第一条用户可见的对话），Agent 自己报不了；
//! - 同一来源对话限速（[`AGENT_CREATE_WINDOW_MS`] 内最多 [`AGENT_CREATE_MAX_PER_WINDOW`] 条），
//!   无人值守时同样允许建、同样计数；
//! - 负责人与验收人只是建议，规则与手动新建一致；`existingThread` 要求对话存在且与来源对话同项目。

use super::agent_constants::{
    AGENT_CREATE_MAX_PER_WINDOW, AGENT_CREATE_WINDOW_MS, AGENT_INTAKE_ID_PREFIX,
    AGENT_REJECTED_LIST_MAX, AGENT_REJECT_NOTICE_HEAD, AGENT_REJECT_NOTICE_REASON_LABEL,
    AGENT_REJECT_NOTICE_TAIL, AGENT_REJECT_NOTICE_TITLE_CLOSE, AGENT_THREAD_KEY_PREFIX,
    VISIBLE_THREAD_WORKSPACE_SQL,
};
use super::agent_types::{AgentTodoInput, AgentTodoReceipt, IntakeAssignee, RejectedTodo};
use super::constants::{DECIDED_BY_HOST, TEXT_MAX_CHARS};
use super::gate;
use super::store::{self, event_kind, NewIntake};
use super::types::{IntakeSource, IntakeState, IntakeStrength, JudgeState};
use crate::issues::codes::{
    IssueError, IssueResult, ISSUE_INTAKE_RATE_LIMITED, ISSUE_INVALID_INPUT,
    ISSUE_REVIEWER_IS_ASSIGNEE,
};
use crate::issues::constants::{
    ACCEPTANCE_MAX_CHARS, DESCRIPTION_MAX_CHARS, PRIORITY_MAX, PRIORITY_MIN, TITLE_MAX_CHARS,
};
use crate::issues::mandate::Policy;
use crate::issues::model::ReviewerKind;
use crate::issues::validate;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

/// 外部线程键：`agent:<来源对话 id>`，限速与「被拒列表」都按它查。
pub fn thread_key(origin: &str) -> String {
    format!("{AGENT_THREAD_KEY_PREFIX}{origin}")
}

fn invalid(message: impl Into<String>) -> IssueError {
    IssueError::new(ISSUE_INVALID_INPUT, message)
}

/// 用户可见对话的项目；对话不存在或已隐藏时为 `None`。
pub fn visible_workspace(
    user_db: &Connection,
    thread_id: &str,
) -> IssueResult<Option<Option<String>>> {
    Ok(user_db
        .query_row(VISIBLE_THREAD_WORKSPACE_SQL, [thread_id], |row| row.get(0))
        .optional()?)
}

/// 来源对话：归属链里第一条用户可见的对话（子代理、工作树作用域归到它们的父对话）。
pub fn origin_thread(
    user_db: &Connection,
    chain: &[String],
) -> IssueResult<(String, Option<String>)> {
    for thread in chain {
        if let Some(workspace) = visible_workspace(user_db, thread)? {
            return Ok((thread.clone(), workspace));
        }
    }
    Err(invalid("查不到发起新建的对话"))
}

/// 建议的对话必须存在、用户可见、与来源对话同项目。
fn same_project_thread(
    user_db: &Connection,
    field: &str,
    thread: Option<&str>,
    workspace: Option<&str>,
) -> IssueResult<String> {
    let thread = thread
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .ok_or_else(|| invalid(format!("{field} 不能为空")))?;
    let thread = validate::id(field, thread)?;
    match visible_workspace(user_db, &thread)? {
        Some(found) if found.as_deref() == workspace => Ok(thread),
        Some(_) => Err(invalid(format!("{field} {thread} 不在同一个项目里"))),
        None => Err(invalid(format!("{field} {thread} 不存在"))),
    }
}

/// 规整后的建议：负责人与验收人已校验。
struct Suggestion {
    assignee: IntakeAssignee,
    assignee_thread: Option<String>,
    reviewer: ReviewerKind,
    reviewer_thread: Option<String>,
}

fn suggestion(
    user_db: &Connection,
    input: &AgentTodoInput,
    workspace: Option<&str>,
) -> IssueResult<Suggestion> {
    let assignee = input.assignee.unwrap_or(IntakeAssignee::NewThread);
    let assignee_thread = match assignee {
        IntakeAssignee::ExistingThread => Some(same_project_thread(
            user_db,
            "assignee_thread_id",
            input.assignee_thread_id.as_deref(),
            workspace,
        )?),
        IntakeAssignee::NewThread | IntakeAssignee::SelfUser => None,
    };
    let reviewer = input.reviewer.unwrap_or(ReviewerKind::Human);
    let reviewer_thread = match reviewer {
        ReviewerKind::Agent => Some(same_project_thread(
            user_db,
            "reviewer_thread_id",
            input.reviewer_thread_id.as_deref(),
            workspace,
        )?),
        ReviewerKind::Human => None,
    };
    if reviewer_thread.is_some() && reviewer_thread == assignee_thread {
        return Err(IssueError::new(
            ISSUE_REVIEWER_IS_ASSIGNEE,
            "验收会话不能是执行会话",
        ));
    }
    Ok(Suggestion {
        assignee,
        assignee_thread,
        reviewer,
        reviewer_thread,
    })
}

fn recent_count(conn: &Connection, origin: &str, now: i64) -> IssueResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM issue_intake
         WHERE source = ?1 AND external_thread_id = ?2 AND created_at > ?3",
        params![
            IntakeSource::Agent.as_str(),
            thread_key(origin),
            now - AGENT_CREATE_WINDOW_MS
        ],
        |row| row.get(0),
    )?)
}

/// 新建一条 Agent 待办，进待接入（不研判）。`chain` 是调用方的归属链（自己在前）。
pub fn create(
    conn: &mut Connection,
    user_db: &Connection,
    chain: &[String],
    input: &AgentTodoInput,
    policy: &Policy,
    now: i64,
) -> IssueResult<AgentTodoReceipt> {
    let (origin, workspace) = origin_thread(user_db, chain)?;
    let title = validate::required("title", &input.title, TITLE_MAX_CHARS)?;
    let description = validate::text("description", &input.description, DESCRIPTION_MAX_CHARS)?;
    let acceptance = validate::text("acceptance", &input.acceptance, ACCEPTANCE_MAX_CHARS)?;
    let priority = input.priority.unwrap_or(PRIORITY_MIN);
    if !(PRIORITY_MIN..=PRIORITY_MAX).contains(&priority) {
        return Err(invalid(format!(
            "priority 须在 {PRIORITY_MIN}～{PRIORITY_MAX}"
        )));
    }
    let picked = suggestion(user_db, input, workspace.as_deref())?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if recent_count(&tx, &origin, now)? >= AGENT_CREATE_MAX_PER_WINDOW {
        return Err(IssueError::new(
            ISSUE_INTAKE_RATE_LIMITED,
            format!(
                "这个对话 {} 分钟内已新建 {AGENT_CREATE_MAX_PER_WINDOW} 条待办，请稍后再建",
                AGENT_CREATE_WINDOW_MS / 60_000
            ),
        ));
    }
    let id = format!("{AGENT_INTAKE_ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    let text: String = description.chars().take(TEXT_MAX_CHARS).collect();
    store::insert(
        &tx,
        &NewIntake {
            id: &id,
            source: IntakeSource::Agent,
            link: &origin,
            external_thread_id: &thread_key(&origin),
            comment_id: "",
            updated_at: now,
            actor: &origin,
            actor_display: None,
            actor_is_bot: false,
            directed: true,
            strength: IntakeStrength::Inferred,
            title: &title,
            text: &text,
            note: None,
            reply_to: Some(&origin),
            cap_tier: gate::cap_tier(IntakeSource::Agent, policy),
            judge_state: JudgeState::Done,
        },
        now,
    )?;
    tx.execute(
        "INSERT INTO issue_intake_agent (intake_id, origin_thread_id, origin_workspace_uuid,
             description, acceptance, priority, due_at, assignee, assignee_thread_id,
             reviewer_kind, reviewer_thread_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            id,
            origin,
            workspace,
            description,
            acceptance,
            priority,
            input.due_at,
            picked.assignee.as_str(),
            picked.assignee_thread,
            picked.reviewer.as_str(),
            picked.reviewer_thread,
            now
        ],
    )?;
    store::add_event(
        &tx,
        &id,
        event_kind::QUEUED,
        IntakeStrength::Inferred.as_str(),
        now,
    )?;
    super::agent_route::record_suggestion(&tx, &id, input.sync_to.as_deref(), &origin, now)?;
    tx.commit()?;
    Ok(AgentTodoReceipt {
        intake_id: id,
        state: IntakeState::Pending.as_str(),
        rejected: rejected_for(conn, std::slice::from_ref(&origin))?,
        origin_thread_id: origin,
    })
}

/// 这些对话新建过、被本人拒绝的待办（新的在前，最多 [`AGENT_REJECTED_LIST_MAX`] 条）。
/// 宿主作废的行（`decided_by = host`，0.4.7 全量比对）不是本人拒绝，不列。
pub fn rejected_for(conn: &Connection, threads: &[String]) -> IssueResult<Vec<RejectedTodo>> {
    let mut stmt = conn.prepare(
        "SELECT id, title, COALESCE(decision_reason, ''), COALESCE(decided_at, updated_at)
         FROM issue_intake WHERE source = ?1 AND external_thread_id = ?2 AND state = ?3
           AND COALESCE(decided_by, '') <> ?5
         ORDER BY decided_at DESC LIMIT ?4",
    )?;
    let mut out = Vec::new();
    for thread in threads {
        let rows = stmt.query_map(
            params![
                IntakeSource::Agent.as_str(),
                thread_key(thread),
                IntakeState::Rejected.as_str(),
                AGENT_REJECTED_LIST_MAX,
                DECIDED_BY_HOST
            ],
            |row| {
                Ok(RejectedTodo {
                    intake_id: row.get(0)?,
                    title: row.get(1)?,
                    reason: row.get(2)?,
                    rejected_at: row.get(3)?,
                })
            },
        )?;
        out.extend(rows.collect::<rusqlite::Result<Vec<_>>>()?);
    }
    out.sort_by(|a, b| b.rejected_at.cmp(&a.rejected_at));
    out.truncate(usize::try_from(AGENT_REJECTED_LIST_MAX).unwrap_or(usize::MAX));
    Ok(out)
}

/// 拒绝后发给来源对话的通知正文。
pub fn reject_notice(title: &str, reason: &str) -> String {
    let mut out = format!("{AGENT_REJECT_NOTICE_HEAD}{title}{AGENT_REJECT_NOTICE_TITLE_CLOSE}");
    if !reason.is_empty() {
        out.push_str(&format!("\n{AGENT_REJECT_NOTICE_REASON_LABEL}{reason}"));
    }
    out.push('\n');
    out.push_str(AGENT_REJECT_NOTICE_TAIL);
    out
}
