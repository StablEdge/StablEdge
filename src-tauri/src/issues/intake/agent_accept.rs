//! 本人接入 Agent 新建的待办（Q98）：按本人最终选的负责人 / 验收人建任务并派发。
//!
//! 授权按 41-2 签发，不可变：actor 记为发起的 Agent 与来源对话（`source:agent/<来源对话>`），
//! 强度为推断，档位不超过 [`super::agent_constants::AGENT_RULE`] 与策略上限。负责人改成什么都不改
//! actor——「谁提的」和「派给谁」是两回事。
//!
//! 首条派发在同一事务里排进投递队列；投递以 Agent actor 的名义，[`may_deliver`] 只放行
//! 「本人接入过的 Agent 待办」；外部来源只放行本人接入并交给 Agent 的（`external_accept`）。

use super::agent_constants::BASIS_PATH_AGENT_INTAKE;
use super::agent_types::{AgentAssignment, AgentIntakeSuggestion, IntakeAssignee};
use super::constants::{
    AUDIT_KIND_INTAKE, AUDIT_REASON_ACCEPTED, BASIS_RULE_USER_ACCEPT, DECIDED_BY_SELF,
    SOURCE_ACTOR_SEPARATOR,
};
use super::decide::{ensure_pending, issue_title, source_actor};
use super::store::{self, event_kind};
use super::types::{IntakeAcceptInput, IntakeSource, IntakeState};
use crate::issues::audit;
use crate::issues::codes::{
    IssueError, IssueResult, ISSUE_INVALID_INPUT, ISSUE_REVIEWER_IS_ASSIGNEE,
    ISSUE_TIER_NOT_GRANTABLE,
};
use crate::issues::constants::{history_kind as hk, HISTORY_ACTOR_SELF};
use crate::issues::delivery;
use crate::issues::mandate::{self, Actor, Basis, Grant, Policy};
use crate::issues::message;
use crate::issues::model::{Activity, AssigneeKind, DeliveryKind, LinkKind, Phase, ReviewerKind};
use crate::issues::rows::{self, add_history};
use crate::issues::store::new_id;
use crate::issues::validate;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

fn invalid(message: &str) -> IssueError {
    IssueError::new(ISSUE_INVALID_INPUT, message)
}

fn thread_id(field: &str, value: Option<&str>) -> IssueResult<String> {
    validate::id(field, value.unwrap_or_default())
}

/// 本人最终的负责人选择：没传就取 Agent 的建议。
pub fn final_assignee(input: &IntakeAcceptInput, agent: &AgentIntakeSuggestion) -> IntakeAssignee {
    input.assignee.unwrap_or(agent.assignee)
}

/// 算出最终的负责人与验收人。`new_thread` 是命令层为「新开对话」建好的对话。
pub fn assignment(
    input: &IntakeAcceptInput,
    agent: &AgentIntakeSuggestion,
    new_thread: Option<&str>,
) -> IssueResult<AgentAssignment> {
    let assignee_thread_id = match final_assignee(input, agent) {
        IntakeAssignee::SelfUser => None,
        IntakeAssignee::NewThread => Some(thread_id(
            "新开的负责对话",
            Some(new_thread.ok_or_else(|| invalid("新开对话要由宿主先建好"))?),
        )?),
        IntakeAssignee::ExistingThread => {
            let chosen = if input.assignee.is_some() {
                input.assignee_thread_id.as_deref()
            } else {
                agent.assignee_thread_id.as_deref()
            };
            Some(thread_id("负责会话", chosen)?)
        }
    };
    let (reviewer_kind, reviewer_thread) = match input.reviewer_kind {
        Some(kind) => (kind, input.reviewer_thread_id.as_deref()),
        None => (agent.reviewer_kind, agent.reviewer_thread_id.as_deref()),
    };
    let reviewer_thread_id = match reviewer_kind {
        ReviewerKind::Agent => Some(thread_id("验收会话", reviewer_thread)?),
        ReviewerKind::Human => None,
    };
    if reviewer_thread_id.is_some() && reviewer_thread_id == assignee_thread_id {
        return Err(IssueError::new(
            ISSUE_REVIEWER_IS_ASSIGNEE,
            "验收会话不能是执行会话",
        ));
    }
    Ok(AgentAssignment {
        assignee_thread_id,
        reviewer_kind,
        reviewer_thread_id,
    })
}

/// 接入 Agent 待办，返回新任务 id。
pub fn accept(
    conn: &mut Connection,
    intake_id: &str,
    input: &IntakeAcceptInput,
    new_thread: Option<&str>,
    policy: &Policy,
    now: i64,
) -> IssueResult<String> {
    // 本机 Agent 来源不是外部任务，没有执行封顶可放开（Q315）。
    crate::issues::exec_cap_release::reject_if_requested(input.allow_exec)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let row = store::get(&tx, intake_id)?;
    ensure_pending(&row)?;
    let agent = row
        .item
        .agent
        .clone()
        .ok_or_else(|| invalid("缺少 Agent 待办的建议内容"))?;
    let cap = row.item.cap_tier;
    let tier = input.max_tier.unwrap_or(cap);
    if tier > cap {
        return Err(IssueError::new(
            ISSUE_TIER_NOT_GRANTABLE,
            format!("这个来源最多只能授予 {}", cap.as_str()),
        ));
    }
    let picked = assignment(input, &agent, new_thread)?;
    let issue_id = new_id();
    let title = issue_title(&row, input);
    let (assignee_kind, activity) = match picked.assignee_thread_id {
        Some(_) => (AssigneeKind::Agent, Activity::Queued),
        None => (AssigneeKind::SelfUser, Activity::Idle),
    };
    tx.execute(
        "INSERT INTO issue (id, title, description, acceptance, priority, due_at, source,
             assignee_kind, assignee_thread_id, reviewer_kind, reviewer_thread_id,
             merge_on_accept, phase, activity, activity_at, created_at, updated_at, type)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, ?12, ?13, ?14, ?14, ?14, ?15)",
        params![
            issue_id,
            title,
            agent.description,
            agent.acceptance,
            agent.priority,
            agent.due_at,
            IntakeSource::Agent.issue_source().as_str(),
            assignee_kind.as_str(),
            picked.assignee_thread_id,
            picked.reviewer_kind.as_str(),
            picked.reviewer_thread_id,
            Phase::Open.as_str(),
            activity.as_str(),
            now,
            super::decide::issue_type_text(&row, input)
        ],
    )?;
    let threads = [
        Some(&agent.origin_thread_id),
        picked.assignee_thread_id.as_ref(),
        picked.reviewer_thread_id.as_ref(),
    ];
    for thread in threads.into_iter().flatten() {
        tx.execute(
            "INSERT OR IGNORE INTO issue_link (issue_id, kind, value) VALUES (?1, ?2, ?3)",
            params![issue_id, LinkKind::Thread.as_str(), thread],
        )?;
    }
    add_history(&tx, &issue_id, HISTORY_ACTOR_SELF, hk::CREATED, &title, now)?;
    crate::issues::team_platform::on_agent_accept(
        &tx,
        &issue_id,
        input.sync_routes.as_deref(),
        &agent.sync_routes,
        now,
    )?;
    let actor = source_actor(&row);
    let mandate = mandate::grant(
        &tx,
        &issue_id,
        &Grant {
            explicit: false,
            max_tier: tier,
            basis: Basis {
                path: BASIS_PATH_AGENT_INTAKE.to_owned(),
                rule: BASIS_RULE_USER_ACCEPT.to_owned(),
                initiator: actor.encode(),
            },
            actor: actor.clone(),
            scope_note: title.clone(),
        },
        policy,
        now,
    )?;
    tx.execute(
        "UPDATE issue_intake SET state = ?1, issue_id = ?2, decided_by = ?3, decided_at = ?4,
             updated_at = ?4 WHERE id = ?5",
        params![
            IntakeState::Accepted.as_str(),
            issue_id,
            DECIDED_BY_SELF,
            now,
            intake_id
        ],
    )?;
    store::add_event(&tx, intake_id, event_kind::ACCEPTED, &issue_id, now)?;
    audit::record(
        &tx,
        &audit::Entry {
            issue_id: intake_id,
            kind: AUDIT_KIND_INTAKE,
            mandate_id: Some(&mandate.id),
            tier: Some(tier),
            allowed: true,
            reason: AUDIT_REASON_ACCEPTED,
            detail: &issue_id,
        },
        now,
    )?;
    if let Some(thread) = &picked.assignee_thread_id {
        let record = rows::get(&tx, &issue_id, now)?.record;
        delivery::enqueue(
            &tx,
            &actor,
            &issue_id,
            thread,
            DeliveryKind::Initial,
            &message::initial(
                &record,
                tier,
                crate::issues::untrusted::source_external(&tx, &issue_id),
            ),
            now,
        )?;
        add_history(
            &tx,
            &issue_id,
            HISTORY_ACTOR_SELF,
            hk::DISPATCHED,
            thread,
            now,
        )?;
    }
    tx.commit()?;
    Ok(issue_id)
}

/// 投递能否以 `actor` 的名义发出：本人；本人接入过的 Agent 待办里的那个 Agent；外部来源只有
/// 本人点「接入」并交给 Agent 的那条任务（Q175-D5，见 `external_accept`）。CLI 一律不行。
pub fn may_deliver(conn: &Connection, actor: &Actor, issue_id: &str) -> IssueResult<bool> {
    let origin = match actor {
        Actor::SelfUser => return Ok(true),
        Actor::Cli(_) => return Ok(false),
        Actor::SourcePerson(who) => {
            let prefix = format!("{}{SOURCE_ACTOR_SEPARATOR}", IntakeSource::Agent.as_str());
            match who.strip_prefix(&prefix) {
                Some(origin) if !origin.is_empty() => origin.to_owned(),
                _ => return super::external_accept::may_deliver_external(conn, who, issue_id),
            }
        }
    };
    Ok(conn
        .query_row(
            "SELECT 1 FROM issue_intake
             WHERE source = ?1 AND state = ?2 AND issue_id = ?3 AND actor = ?4",
            params![
                IntakeSource::Agent.as_str(),
                IntakeState::Accepted.as_str(),
                issue_id,
                origin
            ],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}
