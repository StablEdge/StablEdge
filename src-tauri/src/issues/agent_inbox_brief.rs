//! Agent 待办工具的「我在做的」与「等我验收」（同事三线接口 v1 §2.2，`/secure/issue/inbox`）。
//! 只读本机任务库；给 Agent 的标题、同事名包不可信边界（标题按任务来源判，同事名一律包）。
//!
//! - `list_doing`：没结束、没停下，负责人是本人或本人的某个对话（Agent），不含「等我接」里被拒回来的
//!   （[`declined_back`]）和「等我验收」里的；
//! - `list_review`：我派给同事、对方已交回（本机角色 `assigner`、远端状态 `submitted`），或交给本人
//!   对话、验收人是本人、Agent 已提交等我验收的（不含越档待批，也不含我替同事做完已交回、在等对方
//!   验收的 [`handed_back_delivery`]）。批准 / 打回分两路：`review_via = colleague` 走派发人动作，
//!   `thread` 走本人验收（`issue_review`）。

use super::codes::{IssueError, IssueResult, ISSUE_REVIEW_NOT_PENDING};
use super::colleague::constants::{status as colleague_status, ROLE_ASSIGNER};
use super::model::{Activity, AssigneeKind, IssueRecord, IssueStatus, Phase, ReviewerKind};
use super::service::{declined_back, handed_back_delivery};
use super::untrusted::{source_external, wrap_untrusted};
use rusqlite::Connection;
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BriefAssigneeKind {
    #[serde(rename = "self")]
    SelfUser,
    Thread,
    Colleague,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BriefAssignee {
    pub kind: BriefAssigneeKind,
    /// 对话标题或同事名；本人为空串。同事名已包不可信边界。
    pub display: String,
    /// 负责对话就是发起调用的这个对话（或其归属链上的父对话）。
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub current_thread: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewVia {
    Colleague,
    Thread,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IssueBrief {
    pub issue_id: String,
    pub title: String,
    pub status: IssueStatus,
    pub assignee: BriefAssignee,
    pub due_at: Option<i64>,
    pub updated_at: i64,
    /// 只在 `list_review` 给：谁交回的、什么时候交回的、批准走哪一路。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub submitted_by: Option<BriefAssignee>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub submitted_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub review_via: Option<ReviewVia>,
}

/// 对话标题来源（对话库），测试里可以换。
pub trait ThreadTitles {
    fn title(&self, thread_id: &str) -> Option<String>;
}

impl ThreadTitles for Option<&Connection> {
    fn title(&self, thread_id: &str) -> Option<String> {
        let conn = (*self)?;
        crate::storage::db::thread_question::thread_title(conn, thread_id)
            .ok()
            .flatten()
    }
}

fn is_live(issue: &IssueRecord) -> bool {
    issue.phase == Phase::Open && !issue.stopped
}

fn colleague_submitted(issue: &IssueRecord) -> bool {
    issue.colleague.as_ref().is_some_and(|info| {
        info.role == ROLE_ASSIGNER && info.status == colleague_status::SUBMITTED
    })
}

fn thread_submitted(issue: &IssueRecord) -> bool {
    issue.status == IssueStatus::AwaitingReview
        && issue.reviewer_kind == ReviewerKind::Human
        && issue.assignee_kind == AssigneeKind::Agent
        && issue.escalation_tier.is_none()
        && !handed_back_delivery(issue)
}

/// 等我验收的走哪一路；不是等我验收的为 `None`。
pub fn review_via(issue: &IssueRecord) -> Option<ReviewVia> {
    if !is_live(issue) {
        return None;
    }
    if colleague_submitted(issue) {
        return Some(ReviewVia::Colleague);
    }
    thread_submitted(issue).then_some(ReviewVia::Thread)
}

fn is_doing(issue: &IssueRecord) -> bool {
    is_live(issue)
        && matches!(
            issue.assignee_kind,
            AssigneeKind::SelfUser | AssigneeKind::Agent
        )
        && !declined_back(issue)
        && review_via(issue).is_none()
}

fn assignee_of(
    issue: &IssueRecord,
    threads: &[String],
    titles: &dyn ThreadTitles,
) -> BriefAssignee {
    match issue.assignee_kind {
        AssigneeKind::SelfUser => BriefAssignee {
            kind: BriefAssigneeKind::SelfUser,
            display: String::new(),
            current_thread: false,
        },
        AssigneeKind::Agent => {
            let thread = issue.assignee_thread_id.as_deref().unwrap_or_default();
            BriefAssignee {
                kind: BriefAssigneeKind::Thread,
                display: titles.title(thread).unwrap_or_default(),
                current_thread: !thread.is_empty() && threads.iter().any(|t| t == thread),
            }
        }
        AssigneeKind::Colleague => colleague_of(issue),
    }
}

fn colleague_of(issue: &IssueRecord) -> BriefAssignee {
    let display = issue
        .colleague
        .as_ref()
        .map_or("", |info| info.assignee_display.as_str());
    BriefAssignee {
        kind: BriefAssigneeKind::Colleague,
        display: wrap_untrusted(display, true),
        current_thread: false,
    }
}

fn brief(
    conn: &Connection,
    issue: &IssueRecord,
    threads: &[String],
    titles: &dyn ThreadTitles,
) -> IssueBrief {
    IssueBrief {
        issue_id: issue.id.clone(),
        title: wrap_untrusted(&issue.title, source_external(conn, &issue.id)),
        status: issue.status,
        assignee: assignee_of(issue, threads, titles),
        due_at: issue.due_at,
        updated_at: issue.updated_at,
        submitted_by: None,
        submitted_at: None,
        review_via: None,
    }
}

fn review_brief(
    conn: &Connection,
    issue: &IssueRecord,
    via: ReviewVia,
    threads: &[String],
    titles: &dyn ThreadTitles,
) -> IssueBrief {
    let (by, at) = match via {
        ReviewVia::Colleague => (
            colleague_of(issue),
            issue
                .colleague
                .as_ref()
                .map_or(issue.updated_at, |info| info.status_at),
        ),
        ReviewVia::Thread => {
            let at = if issue.activity == Activity::Submitted {
                issue.activity_at
            } else {
                issue.updated_at
            };
            (assignee_of(issue, threads, titles), at)
        }
    };
    IssueBrief {
        submitted_by: Some(by),
        submitted_at: Some(at),
        review_via: Some(via),
        ..brief(conn, issue, threads, titles)
    }
}

/// `list_doing`（未截断）：最近有动静的在前。
pub fn doing(
    conn: &Connection,
    issues: &[IssueRecord],
    threads: &[String],
    titles: &dyn ThreadTitles,
) -> Vec<IssueBrief> {
    let mut found: Vec<&IssueRecord> = issues.iter().filter(|issue| is_doing(issue)).collect();
    found.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    found
        .into_iter()
        .map(|issue| brief(conn, issue, threads, titles))
        .collect()
}

/// `list_review`（未截断）：交回得早的在前（等得久的先审）。
pub fn review(
    conn: &Connection,
    issues: &[IssueRecord],
    threads: &[String],
    titles: &dyn ThreadTitles,
) -> Vec<IssueBrief> {
    let mut found: Vec<IssueBrief> = issues
        .iter()
        .filter_map(|issue| {
            review_via(issue).map(|via| review_brief(conn, issue, via, threads, titles))
        })
        .collect();
    found.sort_by(|a, b| {
        a.submitted_at
            .cmp(&b.submitted_at)
            .then_with(|| a.issue_id.cmp(&b.issue_id))
    });
    found
}

/// `review_item`：出批准 / 打回卡前校验这条还在等我验收。
pub fn review_item(
    conn: &Connection,
    issues: &[IssueRecord],
    issue_id: &str,
    threads: &[String],
    titles: &dyn ThreadTitles,
) -> IssueResult<IssueBrief> {
    let wanted = issue_id.trim();
    issues
        .iter()
        .find(|issue| issue.id == wanted)
        .and_then(|issue| {
            review_via(issue).map(|via| review_brief(conn, issue, via, threads, titles))
        })
        .ok_or_else(|| {
            IssueError::new(
                ISSUE_REVIEW_NOT_PENDING,
                "这条任务不在等我验收的列表里；请重新 list_review",
            )
        })
}
