//! 验收与越档审批。
//!
//! - 交付后验收人是本人：状态「等我审」，本人通过 / 打回。
//! - 验收人是 Agent：宿主给验收会话投一条验收请求；验收会话必须不是执行会话（按 thread id 校验）。
//! - 通过后要合并：重校合并档。本人验收时「通过」本身就是批准，补签一条合并授权；
//!   Agent 验收时档位不够就转「等我审」（记越档待批），由本人决定。
//! - 通过、打回、批准、驳回都写进历史与审计。

use super::audit;
use super::codes::{
    IssueError, IssueResult, ISSUE_NOT_ASSIGNED, ISSUE_REVIEWER_IS_ASSIGNEE, ISSUE_STATE,
};
use super::constants::{
    history_kind as hk, BASIS_PATH_ESCALATION, BASIS_RULE_SELF_APPROVED, HISTORY_ACTOR_SELF,
    REASON_MAX_CHARS,
};
use super::delivery;
use super::intake::handoff_constants::HANDOFF_ESCALATION_DENIED_MESSAGE;
use super::lifecycle;
use super::mandate::{self, Actor, Basis, Grant, Policy};
use super::message;
use super::model::{Activity, DeliveryKind, IssueRecord, Outcome, Phase, ReviewerKind};
use super::revalidate::revalidate;
use super::review_constants::{
    ESCALATION_APPROVED_NOTE, ESCALATION_DENIED_NOTE, MERGE_APPROVED_NOTE, ONE_SHOT_APPROVED_NOTE,
    ONE_SHOT_TOO_LONG_NOTE,
};
use super::rows::{self, add_history, IssueRow};
use super::tier::Tier;
use super::validate;
use rusqlite::{params, Connection};

/// 谁在验收。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reviewer {
    SelfUser,
    Agent(String),
}

impl Reviewer {
    fn actor(&self) -> String {
        match self {
            Reviewer::SelfUser => HISTORY_ACTOR_SELF.to_owned(),
            Reviewer::Agent(thread) => super::agent::agent_actor(thread),
        }
    }
}

/// 任务的发起人（最近一条授权的 actor）；投递以它的名义，非本人会被 `delivery::enqueue` 拒绝。
pub fn issue_actor(conn: &Connection, id: &str) -> IssueResult<Actor> {
    Ok(mandate::latest(conn, id)?.map_or(Actor::SelfUser, |m| m.actor))
}

fn check_reviewer(row: &IssueRow, reviewer: &Reviewer) -> IssueResult<()> {
    let issue = &row.record;
    if issue.phase != Phase::Open || issue.activity != Activity::Submitted || row.accepted {
        return Err(IssueError::new(ISSUE_STATE, "任务不在待验收状态"));
    }
    match (reviewer, issue.reviewer_kind) {
        (Reviewer::SelfUser, ReviewerKind::Human) => Ok(()),
        (Reviewer::Agent(thread), ReviewerKind::Agent) => {
            if issue.assignee_thread_id.as_deref() == Some(thread.as_str()) {
                return Err(IssueError::new(
                    ISSUE_REVIEWER_IS_ASSIGNEE,
                    "执行会话不能验收自己的任务",
                ));
            }
            if issue.reviewer_thread_id.as_deref() != Some(thread.as_str()) {
                return Err(IssueError::new(
                    ISSUE_NOT_ASSIGNED,
                    "不是这个任务的验收会话",
                ));
            }
            Ok(())
        }
        _ => Err(IssueError::new(ISSUE_NOT_ASSIGNED, "不是这个任务的验收人")),
    }
}

fn enqueue_to_assignee(
    conn: &Connection,
    issue: &IssueRecord,
    kind: DeliveryKind,
    body: &str,
    now: i64,
) -> IssueResult<()> {
    if let Some(thread) = &issue.assignee_thread_id {
        let actor = issue_actor(conn, &issue.id)?;
        delivery::enqueue(conn, &actor, &issue.id, thread, kind, body, now)?;
    }
    Ok(())
}

fn approve_tier(
    conn: &Connection,
    id: &str,
    tier: Tier,
    policy: &Policy,
    now: i64,
) -> IssueResult<()> {
    let current = mandate::latest(conn, id)?;
    let max_tier = current.as_ref().map_or(tier, |m| m.max_tier.max(tier));
    mandate::grant(
        conn,
        id,
        &Grant {
            actor: Actor::SelfUser,
            explicit: true,
            max_tier,
            basis: Basis {
                path: BASIS_PATH_ESCALATION.to_owned(),
                rule: BASIS_RULE_SELF_APPROVED.to_owned(),
                initiator: HISTORY_ACTOR_SELF.to_owned(),
            },
            scope_note: tier.as_str().to_owned(),
        },
        policy,
        now,
    )?;
    Ok(())
}

fn record_review(
    conn: &Connection,
    id: &str,
    by: &str,
    accept: bool,
    reason: &str,
    now: i64,
) -> IssueResult<()> {
    let kind = if accept {
        hk::REVIEW_ACCEPTED
    } else {
        hk::REVIEW_REJECTED
    };
    add_history(conn, id, by, kind, reason, now)?;
    audit::record(
        conn,
        &audit::Entry {
            issue_id: id,
            kind: audit::KIND_REVIEW,
            mandate_id: None,
            tier: None,
            allowed: accept,
            reason: by,
            detail: reason,
        },
        now,
    )
}

/// 给出验收结论。
pub fn review(
    conn: &mut Connection,
    id: &str,
    reviewer: &Reviewer,
    accept: bool,
    reason: &str,
    policy: &Policy,
    now: i64,
) -> IssueResult<IssueRecord> {
    let reason = validate::text("意见", reason, REASON_MAX_CHARS)?;
    let tx = conn.transaction()?;
    let row = rows::get(&tx, id, now)?;
    check_reviewer(&row, reviewer)?;
    let issue = row.record;
    let by = reviewer.actor();
    record_review(&tx, id, &by, accept, &reason, now)?;
    if !accept {
        tx.execute(
            "UPDATE issue SET activity = ?1, activity_at = ?2, updated_at = ?2 WHERE id = ?3",
            params![Activity::Running.as_str(), now, id],
        )?;
        enqueue_to_assignee(
            &tx,
            &issue,
            DeliveryKind::ReviewRejected,
            &message::rejected(&reason),
            now,
        )?;
    } else if !issue.merge_on_accept {
        lifecycle::end(&tx, id, &by, Outcome::Completed, &reason, now)?;
    } else {
        let current = mandate::latest(&tx, id)?;
        let checked = revalidate(current.as_ref(), Tier::Merge, policy);
        audit::record(
            &tx,
            &audit::Entry {
                issue_id: id,
                kind: audit::KIND_REVALIDATE,
                mandate_id: current.as_ref().map(|m| m.id.as_str()),
                tier: Some(Tier::Merge),
                allowed: checked.is_ok(),
                reason: checked.err().map_or(audit::REASON_OK, |r| r.as_str()),
                detail: hk::REVIEW_ACCEPTED,
            },
            now,
        )?;
        if checked.is_ok() || *reviewer == Reviewer::SelfUser {
            if checked.is_err() {
                approve_tier(&tx, id, Tier::Merge, policy, now)?;
            }
            tx.execute(
                "UPDATE issue SET accepted = 1, updated_at = ?1 WHERE id = ?2",
                params![now, id],
            )?;
            enqueue_to_assignee(
                &tx,
                &issue,
                DeliveryKind::Supplement,
                MERGE_APPROVED_NOTE,
                now,
            )?;
        } else {
            tx.execute(
                "UPDATE issue SET accepted = 1, escalation_tier = ?1, escalation_detail = ?2,
                     updated_at = ?3 WHERE id = ?4",
                params![Tier::Merge.as_str(), hk::REVIEW_ACCEPTED, now, id],
            )?;
            add_history(&tx, id, &by, hk::ESCALATION, Tier::Merge.as_str(), now)?;
        }
    }
    tx.commit()?;
    Ok(rows::get(conn, id, now)?.record)
}

/// 本人批准或驳回越档待批。批准时补签一条覆盖该档位的授权并通知执行会话重试。
/// 外部来源交给 Agent 的任务能否批准由 `external_accept::escalation_approvable` 决定（Q175-D5）；
/// 批准时不补签授权，只给刚才被拦下的那一次发一条一次性放行（[`super::one_shot::grant`]，Q196）。
/// 经 `issue_todo_core` 调到这里：能批准的只有宿主命令 `issue_escalation_decide`，终端桥只走
/// `escalation_deny`（`approve` 写死为 `false`）；`/secure/issue` 没有审批动作。
pub fn decide_escalation(
    conn: &mut Connection,
    id: &str,
    approve: bool,
    policy: &Policy,
    now: i64,
) -> IssueResult<IssueRecord> {
    let tx = conn.transaction()?;
    let issue = rows::get(&tx, id, now)?.record;
    let Some(tier) = issue.escalation_tier.filter(|_| issue.phase == Phase::Open) else {
        return Err(IssueError::new(ISSUE_STATE, "没有待批的越档动作"));
    };
    if approve && !super::intake::external_accept::escalation_approvable(&tx, id)? {
        return Err(IssueError::new(
            ISSUE_STATE,
            HANDOFF_ESCALATION_DENIED_MESSAGE,
        ));
    }
    let detail = issue.escalation_detail.as_deref().unwrap_or_default();
    let one_shot = approve && super::intake::external_accept::is_external_handoff(&tx, id)?;
    // 原文超长（带截断标记）：不发一次性放行、不补签授权，只记一条审计，让 Agent 拆短重试。
    let too_long = one_shot && super::one_shot::is_truncated(detail);
    if too_long {
        super::one_shot::refuse_truncated(&tx, id, tier, detail, now)?;
    } else if one_shot {
        super::one_shot::grant(&tx, id, tier, detail, now)?;
    } else if approve {
        approve_tier(&tx, id, tier, policy, now)?;
    }
    tx.execute(
        "UPDATE issue SET escalation_tier = NULL, escalation_detail = NULL, reply_at = ?1,
             updated_at = ?1 WHERE id = ?2",
        params![now, id],
    )?;
    let (kind, note) = match (approve, tier == Tier::Merge && issue.merge_on_accept) {
        (true, _) if too_long => (hk::ESCALATION_APPROVED, ONE_SHOT_TOO_LONG_NOTE),
        (true, _) if one_shot => (hk::ESCALATION_APPROVED, ONE_SHOT_APPROVED_NOTE),
        (true, true) => (hk::ESCALATION_APPROVED, MERGE_APPROVED_NOTE),
        (true, false) => (hk::ESCALATION_APPROVED, ESCALATION_APPROVED_NOTE),
        (false, _) => (hk::ESCALATION_DENIED, ESCALATION_DENIED_NOTE),
    };
    add_history(&tx, id, HISTORY_ACTOR_SELF, kind, tier.as_str(), now)?;
    audit::record(
        &tx,
        &audit::Entry {
            issue_id: id,
            kind: audit::KIND_ESCALATION_DECIDED,
            mandate_id: None,
            tier: Some(tier),
            allowed: approve,
            reason: kind,
            detail,
        },
        now,
    )?;
    enqueue_to_assignee(&tx, &issue, DeliveryKind::Supplement, note, now)?;
    tx.commit()?;
    Ok(rows::get(conn, id, now)?.record)
}
