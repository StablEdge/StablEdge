//! 本人对任务的操作：新建并派发、补充、回答、停止、结束、恢复。全部经宿主命令进来，actor 恒为本人。

use super::codes::{
    IssueError, IssueResult, ISSUE_INVALID_INPUT, ISSUE_MANDATE_DENIED, ISSUE_RESUME_EXPIRED,
    ISSUE_REVIEWER_IS_ASSIGNEE, ISSUE_STATE, ISSUE_STOPPED,
};
use super::constants::{
    history_kind as hk, BASIS_PATH_MANUAL, BASIS_RULE_SELF_CHOSEN, BASIS_RULE_SELF_DEFAULT,
    ENDED_NOTE_SEPARATOR, HISTORY_ACTOR_SELF, NOTE_MAX_CHARS, REASON_MAX_CHARS,
    RESUME_DEFAULT_NOTE, RESUME_WINDOW_MS,
};
use super::delivery;
use super::mandate::{self, Actor, Basis, Grant, Policy, REVOKE_REVALIDATION, REVOKE_STOPPED};
use super::model::{
    Activity, AssigneeKind, DeliveryKind, IssueCreateInput, IssueRecord, IssueSource, LinkKind,
    Outcome, Phase, ReviewerKind,
};
use super::revalidate::revalidate;
use super::rows::{self, add_history};
use super::store::new_id;
use super::tier::{Tier, SELF_DISPATCH_DEFAULT_TIER};
use super::validate;
use super::{message, untrusted};
use crate::issues::audit;
use rusqlite::{params, Connection};

/// 新建任务。负责人是 Agent 时必须带上会话 id（新开对话由命令层先建好再传进来），
/// 同时签发授权并排上首次派发。
pub fn create(
    conn: &mut Connection,
    input: &IssueCreateInput,
    policy: &Policy,
    now: i64,
) -> IssueResult<IssueRecord> {
    let input = validate::create_input(input)?;
    let assignee = match input.assignee_kind {
        AssigneeKind::Agent => Some(
            input
                .assignee_thread_id
                .clone()
                .ok_or_else(|| IssueError::new(ISSUE_INVALID_INPUT, "派给 Agent 时要指定会话"))?,
        ),
        AssigneeKind::SelfUser => None,
        // 派给同事要经 UB 派任务（`colleague` 服务），不能直接建成同事负责。
        AssigneeKind::Colleague => {
            return Err(IssueError::new(
                ISSUE_INVALID_INPUT,
                "派给同事请用派任务，不能直接新建",
            ))
        }
    };
    let reviewer_kind = input.reviewer_kind.unwrap_or(ReviewerKind::Human);
    let reviewer_thread = match reviewer_kind {
        ReviewerKind::Agent => Some(
            input
                .reviewer_thread_id
                .clone()
                .ok_or_else(|| IssueError::new(ISSUE_INVALID_INPUT, "Agent 验收要指定验收会话"))?,
        ),
        ReviewerKind::Human => None,
    };
    if reviewer_thread.is_some() && reviewer_thread == assignee {
        return Err(IssueError::new(
            ISSUE_REVIEWER_IS_ASSIGNEE,
            "验收会话不能是执行会话",
        ));
    }
    let tier = input.max_tier.unwrap_or(SELF_DISPATCH_DEFAULT_TIER);
    let source = input.source.unwrap_or(IssueSource::Manual);
    super::links::ensure_not_converted(conn, &input.links)?;
    let activity = if assignee.is_some() {
        Activity::Queued
    } else {
        Activity::Idle
    };
    let id = new_id();
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO issue (id, title, description, acceptance, priority, due_at, source,
             assignee_kind, assignee_thread_id, reviewer_kind, reviewer_thread_id,
             merge_on_accept, phase, activity, activity_at, created_at, updated_at, type)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15, ?15, ?16)",
        params![
            id,
            input.title,
            input.description,
            input.acceptance,
            input.priority,
            input.due_at,
            source.as_str(),
            input.assignee_kind.as_str(),
            assignee,
            reviewer_kind.as_str(),
            reviewer_thread,
            input.merge_on_accept,
            Phase::Open.as_str(),
            activity.as_str(),
            now,
            super::issue_type::type_text(input.issue_type)
        ],
    )?;
    let mut links = input.links.clone();
    for thread in assignee.iter().chain(reviewer_thread.iter()) {
        links.push(super::model::IssueLink {
            kind: LinkKind::Thread,
            value: thread.clone(),
            deleted: false,
        });
    }
    for link in &links {
        tx.execute(
            "INSERT OR IGNORE INTO issue_link (issue_id, kind, value) VALUES (?1, ?2, ?3)",
            params![id, link.kind.as_str(), link.value],
        )?;
    }
    add_history(&tx, &id, HISTORY_ACTOR_SELF, hk::CREATED, &input.title, now)?;
    #[cfg(not(feature = "me"))]
    super::sync::routes::validate_and_replace(&tx, &id, &input.sync_routes, now)?;
    #[cfg(feature = "me")]
    if !input.sync_routes.is_empty() {
        tracing::debug!("issues: Me 没有任务同步，新建任务带的同步路由不落库");
    }
    let rule = if input.max_tier.is_some() {
        BASIS_RULE_SELF_CHOSEN
    } else {
        BASIS_RULE_SELF_DEFAULT
    };
    mandate::grant(
        &tx,
        &id,
        &Grant {
            actor: Actor::SelfUser,
            explicit: true,
            max_tier: tier,
            basis: Basis {
                path: BASIS_PATH_MANUAL.to_owned(),
                rule: rule.to_owned(),
                initiator: HISTORY_ACTOR_SELF.to_owned(),
            },
            scope_note: input.title.clone(),
        },
        policy,
        now,
    )?;
    if let Some(thread) = &assignee {
        let record = rows::get(&tx, &id, now)?.record;
        delivery::enqueue(
            &tx,
            &Actor::SelfUser,
            &id,
            thread,
            DeliveryKind::Initial,
            &message::initial(&record, tier, untrusted::source_external(&tx, &id)),
            now,
        )?;
        add_history(&tx, &id, HISTORY_ACTOR_SELF, hk::DISPATCHED, thread, now)?;
    }
    tx.commit()?;
    Ok(rows::get(conn, &id, now)?.record)
}

fn open_issue(conn: &Connection, id: &str, now: i64) -> IssueResult<IssueRecord> {
    let issue = rows::get(conn, id, now)?.record;
    if issue.phase != Phase::Open {
        return Err(IssueError::new(ISSUE_STATE, "任务已结束"));
    }
    Ok(issue)
}

/// 本人补充说明或回答提问；会清掉待答问题并记一次回复（解除「卡住」）。
pub fn reply(conn: &mut Connection, id: &str, text: &str, now: i64) -> IssueResult<IssueRecord> {
    let text = validate::required("内容", text, NOTE_MAX_CHARS)?;
    let tx = conn.transaction()?;
    let issue = open_issue(&tx, id, now)?;
    let answering = issue.question.is_some();
    tx.execute(
        "UPDATE issue SET question = NULL, reply_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![now, id],
    )?;
    let kind = if answering {
        hk::ANSWER
    } else {
        hk::SUPPLEMENT
    };
    add_history(&tx, id, HISTORY_ACTOR_SELF, kind, &text, now)?;
    if let Some(thread) = &issue.assignee_thread_id {
        let body = if answering {
            message::answer(&text)
        } else {
            text.clone()
        };
        delivery::enqueue(
            &tx,
            &Actor::SelfUser,
            id,
            thread,
            DeliveryKind::Supplement,
            &body,
            now,
        )?;
    }
    tx.commit()?;
    Ok(rows::get(conn, id, now)?.record)
}

/// 结束任务（不撤回授权，可在窗口内恢复）。历史正文只记 outcome：停止、验收等调用方
/// 另有带原因的历史条目，这里不重复。
pub fn end(
    conn: &Connection,
    id: &str,
    by: &str,
    outcome: Outcome,
    reason: &str,
    now: i64,
) -> IssueResult<()> {
    finish(conn, id, by, outcome, reason, false, now)
}

/// 「结束」历史正文：outcome，本人备注非空时接分隔符与备注。
fn ended_history_text(outcome: Outcome, note: &str) -> String {
    if note.is_empty() {
        outcome.as_str().to_owned()
    } else {
        format!("{}{ENDED_NOTE_SEPARATOR}{note}", outcome.as_str())
    }
}

fn finish(
    conn: &Connection,
    id: &str,
    by: &str,
    outcome: Outcome,
    reason: &str,
    note_in_history: bool,
    now: i64,
) -> IssueResult<()> {
    let reason = validate::text("原因", reason, REASON_MAX_CHARS)?;
    open_issue(conn, id, now)?;
    conn.execute(
        "UPDATE issue SET phase = ?1, ended_by = ?2, outcome = ?3, end_reason = ?4,
             ended_at = ?5, updated_at = ?5, question = NULL, escalation_tier = NULL,
             escalation_detail = NULL, self_started_at = NULL WHERE id = ?6",
        params![Phase::Ended.as_str(), by, outcome.as_str(), reason, now, id],
    )?;
    delivery::drop_unsent(conn, id)?;
    let note = if note_in_history { reason.as_str() } else { "" };
    let text = ended_history_text(outcome, note);
    add_history(conn, id, by, hk::ENDED, &text, now)?;
    super::intake::writeback::on_end(conn, id, outcome, now)
}

/// 本人停止：结束为 cancelled，并撤回授权。被停止的任务不能再被消息唤醒，也不能恢复。
pub fn stop(conn: &mut Connection, id: &str, reason: &str, now: i64) -> IssueResult<IssueRecord> {
    let tx = conn.transaction()?;
    end(&tx, id, HISTORY_ACTOR_SELF, Outcome::Cancelled, reason, now)?;
    tx.execute("UPDATE issue SET stopped = 1 WHERE id = ?1", [id])?;
    if let Some(current) = mandate::latest(&tx, id)? {
        mandate::revoke(&tx, &current, REVOKE_STOPPED, reason, now)?;
    }
    add_history(&tx, id, HISTORY_ACTOR_SELF, hk::STOPPED, reason, now)?;
    tx.commit()?;
    Ok(rows::get(conn, id, now)?.record)
}

/// 本人结束（completed / closed / dropped 等，不撤回授权）。备注同时写进 `end_reason` 与「结束」历史。
pub fn close(
    conn: &mut Connection,
    id: &str,
    outcome: Outcome,
    reason: &str,
    now: i64,
) -> IssueResult<IssueRecord> {
    let tx = conn.transaction()?;
    finish(&tx, id, HISTORY_ACTOR_SELF, outcome, reason, true, now)?;
    tx.commit()?;
    Ok(rows::get(conn, id, now)?.record)
}

/// 恢复已结束的任务：没被停止、在恢复窗口内、授权重校通过，才重新打开并投递恢复说明。
pub fn resume(
    conn: &mut Connection,
    id: &str,
    note: &str,
    policy: &Policy,
    now: i64,
) -> IssueResult<IssueRecord> {
    let note = validate::text("说明", note, NOTE_MAX_CHARS)?;
    let note = if note.is_empty() {
        RESUME_DEFAULT_NOTE.to_owned()
    } else {
        note
    };
    let tx = conn.transaction()?;
    let issue = rows::get(&tx, id, now)?.record;
    if issue.phase != Phase::Ended {
        return Err(IssueError::new(ISSUE_STATE, "任务还没结束"));
    }
    if issue.stopped {
        return Err(IssueError::new(ISSUE_STOPPED, "任务已被停止，请重新派发"));
    }
    if issue
        .ended_at
        .is_none_or(|ended| now.saturating_sub(ended) > RESUME_WINDOW_MS)
    {
        return Err(IssueError::new(
            ISSUE_RESUME_EXPIRED,
            "超过恢复期限，请重新派发",
        ));
    }
    let current = mandate::latest(&tx, id)?;
    let checked = revalidate(current.as_ref(), Tier::ReadOnly, policy);
    audit::record(
        &tx,
        &audit::Entry {
            issue_id: id,
            kind: audit::KIND_REVALIDATE,
            mandate_id: current.as_ref().map(|m| m.id.as_str()),
            tier: Some(Tier::ReadOnly),
            allowed: checked.is_ok(),
            reason: checked.err().map_or(audit::REASON_OK, |r| r.as_str()),
            detail: hk::RESUMED,
        },
        now,
    )?;
    if let Err(reason) = checked {
        if let (Some(current), true) = (&current, reason.invalidates_mandate()) {
            mandate::revoke(&tx, current, REVOKE_REVALIDATION, reason.as_str(), now)?;
        }
        tx.commit()?;
        return Err(IssueError::new(
            ISSUE_MANDATE_DENIED,
            format!("授权已失效（{}），请重新派发", reason.as_str()),
        ));
    }
    tx.execute(
        "UPDATE issue SET phase = ?1, ended_by = NULL, outcome = NULL, end_reason = NULL,
             ended_at = NULL, accepted = 0, activity = ?2, activity_at = ?3, updated_at = ?3,
             self_started_at = NULL WHERE id = ?4",
        params![Phase::Open.as_str(), issue.resumed_as().as_str(), now, id],
    )?;
    add_history(&tx, id, HISTORY_ACTOR_SELF, hk::RESUMED, &note, now)?;
    if let Some(thread) = &issue.assignee_thread_id {
        delivery::enqueue(
            &tx,
            &Actor::SelfUser,
            id,
            thread,
            DeliveryKind::Resume,
            &note,
            now,
        )?;
    }
    tx.commit()?;
    Ok(rows::get(conn, id, now)?.record)
}
