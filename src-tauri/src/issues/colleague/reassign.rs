//! 改负责人：改回自己、改给 Agent。不受同事开关影响（开关只管「派给同事」，见
//! [`super::assign::ensure_enabled`]）。派给同事走 [`super::assign`]（要先经 UB）。
//!
//! 外部来源（GitHub、飞书、飞书项目、同事）改给 Agent 按 Q179 封顶：档位不超过
//! `EXTERNAL_HANDOFF_CAP`（只做到本地），验收人只能是本人；有本人接入记录时补一条 `user_handoff`
//! 事件、授权仍记外部发起人，与 D5「本人接入并交给 Agent」走同一套放行（`may_deliver_external`）。
//! 团队指派、带 `trigger_ref` 的同事请求只能交给自己。
//!
//! 放开执行（Q315 后续，`allow_exec`）：与接入卡片同口径。只有外部来源、且有本人接入记录的任务
//! 改给 Agent 时才能放开，是不是外部由宿主按任务来源与接入记录推导，不信前端；其余情况传真值一律
//! `ISSUE_INVALID_INPUT` 拒绝（fail closed），且在任何写入之前拒。默认不放开。

use super::assign::in_flight_task;
use super::constants::{BASIS_PATH_REASSIGN, HISTORY_KIND_REASSIGNED};
use crate::issues::codes::{
    IssueError, IssueResult, ISSUE_ACTOR_NOT_SELF, ISSUE_COLLEAGUE_IN_FLIGHT, ISSUE_INVALID_INPUT,
    ISSUE_REVIEWER_IS_ASSIGNEE, ISSUE_STATE,
};
use crate::issues::constants::{
    history_kind as hk, BASIS_RULE_SELF_CHOSEN, BASIS_RULE_SELF_DEFAULT,
    HISTORY_ACTOR_AGENT_PREFIX, HISTORY_ACTOR_SELF,
};
use crate::issues::delivery;
use crate::issues::exec_cap_release;
use crate::issues::intake::constants::{DECIDED_BY_SELF, SOURCE_ACTOR_SEPARATOR};
use crate::issues::intake::external_accept::has_trigger_ref;
use crate::issues::intake::handoff_constants::{
    BASIS_RULE_USER_HANDOFF, HANDOFF_DENIED_MESSAGE, HANDOFF_REVIEWER_MESSAGE,
};
use crate::issues::intake::handoff_rules::{handoff_tier, is_handoff_issue_source};
use crate::issues::intake::store::{add_event, event_kind};
use crate::issues::intake::types::IntakeState;
use crate::issues::mandate::{self, Actor, Basis, Grant, Policy};
use crate::issues::message;
use crate::issues::model::{
    Activity, AssigneeKind, DeliveryKind, IssueRecord, IssueSource, LinkKind, Phase, ReviewerKind,
};
use crate::issues::rows::{self, add_history};
use crate::issues::sync_shared::todo::{ensure_writable, WriteKind};
use crate::issues::tier::{Tier, SELF_DISPATCH_DEFAULT_TIER};
use crate::issues::validate;
use rusqlite::{params, Connection, OptionalExtension};

/// 改给谁。`Colleague` 不在这里：派给同事要先经 UB。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReassignTarget {
    SelfUser,
    Agent {
        thread_id: String,
        reviewer_kind: Option<ReviewerKind>,
        reviewer_thread_id: Option<String>,
        max_tier: Option<Tier>,
        /// 交给 Agent 时顺手把外部任务的执行封顶从 `no_exec` 放开到 `local_edit`。默认 `false`。
        allow_exec: bool,
    },
}

/// 本人接入的、已接入的那条记录：(接入 id, 来源, 发起人)。
fn accepted_intake(
    conn: &Connection,
    issue_id: &str,
) -> IssueResult<Option<(String, String, String)>> {
    Ok(conn
        .query_row(
            "SELECT id, source, actor FROM issue_intake
             WHERE issue_id = ?1 AND state = ?2 AND decided_by = ?3
             ORDER BY decided_at, id LIMIT 1",
            params![issue_id, IntakeState::Accepted.as_str(), DECIDED_BY_SELF],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?)
}

fn open_issue(conn: &Connection, issue_id: &str, now: i64) -> IssueResult<IssueRecord> {
    let issue = rows::get(conn, issue_id, now)?.record;
    if issue.phase != Phase::Open || issue.stopped {
        return Err(IssueError::new(ISSUE_STATE, "任务已结束，不能改负责人"));
    }
    if let Some(row) = in_flight_task(conn, issue_id)? {
        return Err(IssueError::new(
            ISSUE_COLLEAGUE_IN_FLIGHT,
            "这条任务还有在途的派任务，先取消它",
        )
        .with_key(row.info.share_uuid));
    }
    Ok(issue)
}

/// 命令层入口：先过待办上云的只读守卫（钩子行、别的设备执行的镜像不能改负责人，
/// `ISSUE_SYNC_READ_ONLY`），再 [`reassign`]。收回（`recall`）内部改回自己不走这里。
pub fn reassign_writable(
    conn: &Connection,
    issue_id: &str,
    target: &ReassignTarget,
    policy: &Policy,
    now: i64,
) -> IssueResult<IssueRecord> {
    ensure_writable(conn, issue_id, WriteKind::Execution)?;
    reassign(conn, issue_id, target, policy, now)
}

/// 改负责人。调用方负责事务；命令层在改给同事前另走 [`super::assign`]。
pub fn reassign(
    conn: &Connection,
    issue_id: &str,
    target: &ReassignTarget,
    policy: &Policy,
    now: i64,
) -> IssueResult<IssueRecord> {
    let issue = open_issue(conn, issue_id, now)?;
    match target {
        ReassignTarget::SelfUser => to_self(conn, &issue, now),
        ReassignTarget::Agent {
            thread_id,
            reviewer_kind,
            reviewer_thread_id,
            max_tier,
            allow_exec,
        } => {
            let thread = validate::id("负责会话", thread_id)?;
            if *allow_exec {
                ensure_releasable(conn, &issue)?;
            }
            let reviewer = reviewer_kind.unwrap_or(issue.reviewer_kind);
            let reviewer_thread = match reviewer {
                ReviewerKind::Human => None,
                ReviewerKind::Agent => Some(validate::id(
                    "验收会话",
                    reviewer_thread_id
                        .as_deref()
                        .or(issue.reviewer_thread_id.as_deref())
                        .unwrap_or_default(),
                )?),
            };
            if reviewer_thread.as_deref() == Some(thread.as_str()) {
                return Err(IssueError::new(
                    ISSUE_REVIEWER_IS_ASSIGNEE,
                    "验收会话不能是执行会话",
                ));
            }
            to_agent(
                conn,
                &issue,
                &thread,
                (reviewer, reviewer_thread),
                (*max_tier, *allow_exec),
                policy,
                now,
            )
        }
    }
}

/// 放开执行的前置判定（写入前）：只有外部来源、且有本人接入记录的任务可以；其余拒绝。
fn ensure_releasable(conn: &Connection, issue: &IssueRecord) -> IssueResult<()> {
    exec_cap_release::reject_if_requested(!is_handoff_issue_source(&issue.source))?;
    if accepted_intake(conn, &issue.id)?.is_none() {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            exec_cap_release::NO_INTAKE_MESSAGE,
        ));
    }
    Ok(())
}

fn to_self(conn: &Connection, issue: &IssueRecord, now: i64) -> IssueResult<IssueRecord> {
    conn.execute(
        "UPDATE issue SET assignee_kind = ?1, assignee_thread_id = NULL, activity = ?2,
             activity_at = ?3, question = NULL, updated_at = ?3, self_started_at = NULL
         WHERE id = ?4",
        params![
            AssigneeKind::SelfUser.as_str(),
            Activity::Idle.as_str(),
            now,
            issue.id
        ],
    )?;
    delivery::drop_unsent(conn, &issue.id)?;
    add_history(
        conn,
        &issue.id,
        HISTORY_ACTOR_SELF,
        HISTORY_KIND_REASSIGNED,
        HISTORY_ACTOR_SELF,
        now,
    )?;
    Ok(rows::get(conn, &issue.id, now)?.record)
}

/// 签授权：外部来源封顶并沿用 D5 的放行标记；其余记本人派发。返回授予的档位。
fn grant_for_agent(
    conn: &Connection,
    issue: &IssueRecord,
    reviewer: ReviewerKind,
    max_tier: Option<Tier>,
    policy: &Policy,
    now: i64,
) -> IssueResult<Tier> {
    let external = is_handoff_issue_source(&issue.source);
    if issue.source == IssueSource::Team.as_str() {
        return Err(IssueError::new(
            ISSUE_ACTOR_NOT_SELF,
            HANDOFF_DENIED_MESSAGE,
        ));
    }
    if !external {
        let tier = max_tier.unwrap_or(SELF_DISPATCH_DEFAULT_TIER);
        let rule = if max_tier.is_some() {
            BASIS_RULE_SELF_CHOSEN
        } else {
            BASIS_RULE_SELF_DEFAULT
        };
        let basis = Basis {
            path: BASIS_PATH_REASSIGN.to_owned(),
            rule: rule.to_owned(),
            initiator: HISTORY_ACTOR_SELF.to_owned(),
        };
        mandate::grant(
            conn,
            &issue.id,
            &Grant {
                actor: Actor::SelfUser,
                explicit: true,
                max_tier: tier,
                basis,
                scope_note: issue.title.clone(),
            },
            policy,
            now,
        )?;
        return Ok(tier);
    }
    if reviewer != ReviewerKind::Human {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            HANDOFF_REVIEWER_MESSAGE,
        ));
    }
    let tier = handoff_tier(max_tier, Tier::Commit)?;
    let intake = accepted_intake(conn, &issue.id)?;
    if let Some((intake_id, _, _)) = &intake {
        if has_trigger_ref(conn, intake_id)? {
            return Err(IssueError::new(
                ISSUE_ACTOR_NOT_SELF,
                HANDOFF_DENIED_MESSAGE,
            ));
        }
    }
    let actor = match &intake {
        Some((_, source, who)) => {
            Actor::SourcePerson(format!("{source}{SOURCE_ACTOR_SEPARATOR}{who}"))
        }
        None => Actor::SelfUser,
    };
    mandate::grant(
        conn,
        &issue.id,
        &Grant {
            basis: Basis {
                path: BASIS_PATH_REASSIGN.to_owned(),
                rule: BASIS_RULE_USER_HANDOFF.to_owned(),
                initiator: actor.encode(),
            },
            actor,
            explicit: true,
            max_tier: tier,
            scope_note: issue.title.clone(),
        },
        policy,
        now,
    )?;
    if let Some((intake_id, _, _)) = &intake {
        add_event(conn, intake_id, event_kind::USER_HANDOFF, &issue.id, now)?;
    }
    Ok(tier)
}

fn to_agent(
    conn: &Connection,
    issue: &IssueRecord,
    thread: &str,
    (reviewer, reviewer_thread): (ReviewerKind, Option<String>),
    (max_tier, allow_exec): (Option<Tier>, bool),
    policy: &Policy,
    now: i64,
) -> IssueResult<IssueRecord> {
    let tier = grant_for_agent(conn, issue, reviewer, max_tier, policy, now)?;
    if allow_exec {
        // grant_for_agent 已补 `user_handoff`；release 再按 is_external 复核一次，已放开的不重复记。
        exec_cap_release::release(conn, &issue.id, now)?;
    }
    delivery::drop_unsent(conn, &issue.id)?;
    conn.execute(
        "UPDATE issue SET assignee_kind = ?1, assignee_thread_id = ?2, reviewer_kind = ?3,
             reviewer_thread_id = ?4, activity = ?5, activity_at = ?6, question = NULL,
             accepted = 0, updated_at = ?6, self_started_at = NULL
         WHERE id = ?7",
        params![
            AssigneeKind::Agent.as_str(),
            thread,
            reviewer.as_str(),
            reviewer_thread,
            Activity::Queued.as_str(),
            now,
            issue.id
        ],
    )?;
    for value in std::iter::once(thread).chain(reviewer_thread.as_deref()) {
        conn.execute(
            "INSERT OR IGNORE INTO issue_link (issue_id, kind, value) VALUES (?1, ?2, ?3)",
            params![issue.id, LinkKind::Thread.as_str(), value],
        )?;
    }
    let record = rows::get(conn, &issue.id, now)?.record;
    delivery::enqueue(
        conn,
        &Actor::SelfUser,
        &issue.id,
        thread,
        DeliveryKind::Initial,
        &message::initial(
            &record,
            tier,
            crate::issues::untrusted::source_external(conn, &issue.id),
        ),
        now,
    )?;
    let text = format!("{HISTORY_ACTOR_AGENT_PREFIX}{thread}");
    for (kind, body) in [
        (HISTORY_KIND_REASSIGNED, text.as_str()),
        (hk::DISPATCHED, thread),
    ] {
        add_history(conn, &issue.id, HISTORY_ACTOR_SELF, kind, body, now)?;
    }
    Ok(rows::get(conn, &issue.id, now)?.record)
}
