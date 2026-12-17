//! Agent 会话经 `/secure/issue` 能做的事：读派给自己的任务、上报进展、写备注、提问、交付，
//! 以及作为验收会话给出结论。
//!
//! 只能碰派给自己（或自己所属父对话）的任务；没有删除、改验收人、改授权的入口。
//! 这里的 `threads` 由宿主根据调用方 thread 解析出的归属链（自己 + 父对话），不是 Agent 自报的。

use super::codes::{
    IssueError, IssueResult, ISSUE_INVALID_INPUT, ISSUE_NOT_ASSIGNED, ISSUE_REVIEWER_IS_ASSIGNEE,
    ISSUE_STATE,
};
use super::constants::{history_kind as hk, HISTORY_ACTOR_AGENT_PREFIX, NOTE_MAX_CHARS};
use super::delivery;
use super::mandate::Policy;
use super::message;
use super::model::{Activity, DeliveryKind, IssueRecord, Phase, ReviewerKind};
use super::review::{self, issue_actor, Reviewer};
use super::rows::{self, add_history};
use super::validate;
use rusqlite::{params, Connection};

pub fn agent_actor(thread: &str) -> String {
    format!("{HISTORY_ACTOR_AGENT_PREFIX}{thread}")
}

/// Agent 能上报的进展；交付走 [`submit`]，排队由宿主决定。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReportedActivity {
    Running,
    Idle,
    Blocked,
    Failed,
}

impl ReportedActivity {
    fn activity(self) -> Activity {
        match self {
            ReportedActivity::Running => Activity::Running,
            ReportedActivity::Idle => Activity::Idle,
            ReportedActivity::Blocked => Activity::Blocked,
            ReportedActivity::Failed => Activity::Failed,
        }
    }
}

/// 派给这些会话、或由这些会话验收的未结束任务。
pub fn list_mine(conn: &Connection, threads: &[String], now: i64) -> IssueResult<Vec<IssueRecord>> {
    let mut found: Vec<IssueRecord> = rows::list(conn, true, now)?
        .into_iter()
        .filter(|issue| {
            threads.iter().any(|thread| {
                issue.assignee_thread_id.as_deref() == Some(thread.as_str())
                    || issue.reviewer_thread_id.as_deref() == Some(thread.as_str())
            })
        })
        .collect();
    found.sort_by_key(|issue| std::cmp::Reverse(issue.priority));
    Ok(found)
}

/// 派给自己的任务；返回 (任务, 命中的会话)。别人的任务一律当作不存在。
fn assigned(
    conn: &Connection,
    threads: &[String],
    id: &str,
    now: i64,
) -> IssueResult<(IssueRecord, String)> {
    let issue = rows::find(conn, id, now)?
        .map(|row| row.record)
        .ok_or_else(|| IssueError::new(ISSUE_NOT_ASSIGNED, "没有派给你的这个任务"))?;
    let owner = threads
        .iter()
        .find(|thread| issue.assignee_thread_id.as_deref() == Some(thread.as_str()))
        .cloned()
        .ok_or_else(|| IssueError::new(ISSUE_NOT_ASSIGNED, "没有派给你的这个任务"))?;
    if issue.phase != Phase::Open {
        return Err(IssueError::new(ISSUE_STATE, "任务已结束"));
    }
    Ok((issue, owner))
}

/// 读一个派给自己或由自己验收的任务。
pub fn get(conn: &Connection, threads: &[String], id: &str, now: i64) -> IssueResult<IssueRecord> {
    list_mine(conn, threads, now)?
        .into_iter()
        .find(|issue| issue.id == id)
        .ok_or_else(|| IssueError::new(ISSUE_NOT_ASSIGNED, "没有派给你的这个任务"))
}

pub fn report(
    conn: &Connection,
    threads: &[String],
    id: &str,
    status: ReportedActivity,
    text: &str,
    now: i64,
) -> IssueResult<IssueRecord> {
    let text = validate::text("说明", text, NOTE_MAX_CHARS)?;
    let (_, owner) = assigned(conn, threads, id, now)?;
    let activity = status.activity();
    conn.execute(
        "UPDATE issue SET activity = ?1, activity_at = ?2, accepted = 0, host_restarted = 0,
             updated_at = ?2 WHERE id = ?3",
        params![activity.as_str(), now, id],
    )?;
    let line = if text.is_empty() {
        activity.as_str().to_owned()
    } else {
        format!("{}: {text}", activity.as_str())
    };
    add_history(conn, id, &agent_actor(&owner), hk::STATUS, &line, now)?;
    Ok(rows::get(conn, id, now)?.record)
}

/// 进展备注；同时算一次进展（刷新卡住计时）。
pub fn note(
    conn: &Connection,
    threads: &[String],
    id: &str,
    text: &str,
    now: i64,
) -> IssueResult<IssueRecord> {
    let text = validate::required("备注", text, NOTE_MAX_CHARS)?;
    let (issue, owner) = assigned(conn, threads, id, now)?;
    if issue.activity == Activity::Running {
        conn.execute(
            "UPDATE issue SET activity_at = ?1, updated_at = ?1 WHERE id = ?2",
            params![now, id],
        )?;
    }
    add_history(conn, id, &agent_actor(&owner), hk::NOTE, &text, now)?;
    Ok(rows::get(conn, id, now)?.record)
}

/// 结构化提问：任务转「等我回答」，本人回答后清掉。
pub fn ask(
    conn: &Connection,
    threads: &[String],
    id: &str,
    question: &str,
    now: i64,
) -> IssueResult<IssueRecord> {
    let question = validate::required("问题", question, NOTE_MAX_CHARS)?;
    let (_, owner) = assigned(conn, threads, id, now)?;
    conn.execute(
        "UPDATE issue SET question = ?1, updated_at = ?2 WHERE id = ?3",
        params![question, now, id],
    )?;
    add_history(conn, id, &agent_actor(&owner), hk::QUESTION, &question, now)?;
    Ok(rows::get(conn, id, now)?.record)
}

/// 交付。验收人是 Agent 时给验收会话投一条验收请求。
pub fn submit(
    conn: &mut Connection,
    threads: &[String],
    id: &str,
    summary: &str,
    now: i64,
) -> IssueResult<IssueRecord> {
    let summary = validate::text("交付说明", summary, NOTE_MAX_CHARS)?;
    let tx = conn.transaction()?;
    let (issue, owner) = assigned(&tx, threads, id, now)?;
    tx.execute(
        "UPDATE issue SET activity = ?1, activity_at = ?2, accepted = 0, question = NULL,
             updated_at = ?2 WHERE id = ?3",
        params![Activity::Submitted.as_str(), now, id],
    )?;
    add_history(&tx, id, &agent_actor(&owner), hk::SUBMITTED, &summary, now)?;
    if issue.reviewer_kind == ReviewerKind::Agent {
        let reviewer = issue
            .reviewer_thread_id
            .clone()
            .ok_or_else(|| IssueError::new(ISSUE_INVALID_INPUT, "缺验收会话"))?;
        let actor = issue_actor(&tx, id)?;
        let external = super::untrusted::source_external(&tx, id);
        let body = message::review_request(&issue, &summary, external);
        delivery::enqueue(
            &tx,
            &actor,
            id,
            &reviewer,
            DeliveryKind::ReviewRequest,
            &body,
            now,
        )?;
    }
    tx.commit()?;
    Ok(rows::get(conn, id, now)?.record)
}

/// 作为验收会话给出结论。归属链里要有登记的验收会话，且不能有执行会话
/// （执行会话的子代理、或挂在执行会话下的验收会话都不能验收）。
pub fn review(
    conn: &mut Connection,
    threads: &[String],
    id: &str,
    accept: bool,
    reason: &str,
    policy: &Policy,
    now: i64,
) -> IssueResult<IssueRecord> {
    let issue = get(conn, threads, id, now)?;
    let in_chain = |thread: &Option<String>| {
        thread
            .as_ref()
            .is_some_and(|thread| threads.contains(thread))
    };
    if in_chain(&issue.assignee_thread_id) {
        return Err(IssueError::new(
            ISSUE_REVIEWER_IS_ASSIGNEE,
            "执行会话不能验收自己的任务",
        ));
    }
    let caller = if in_chain(&issue.reviewer_thread_id) {
        issue.reviewer_thread_id.clone().unwrap_or_default()
    } else {
        threads.first().cloned().unwrap_or_default()
    };
    review::review(
        conn,
        id,
        &Reviewer::Agent(caller),
        accept,
        reason,
        policy,
        now,
    )
}
