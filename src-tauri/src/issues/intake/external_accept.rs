//! 外部来源接入后交给 Agent（Q175-D5，受 Q179 三道限制）：
//!
//! 1. 只有本人在界面上点「接入」（[`Decider::SelfUser`]）才算本人派发；自动接入、规则接入、
//!    团队指派、带 `trigger_ref` 的同事请求都只能交给自己（[`may_handoff`]）。
//! 2. 授权的 actor 仍记外部发起人（`source:<来源>/<发起人>`），不可变；投递身份记本人：首派以
//!    [`Actor::SelfUser`] 排队，历史记 `dispatched`、actor = `self`。
//! 3. 档位封顶 `EXTERNAL_HANDOFF_CAP`（只做到本地），不能提交、推送、对外发送；越档动作照常经
//!    `gate` 转「等我审」，本人能否批准由 [`escalation_approvable`] 决定。
//!
//! 「本人接入并交给 Agent」的落库标记是一条 `user_handoff` 准入事件（detail = 任务 id）；之后以
//! 外部发起人名义的投递（验收打回、越档批复、重启恢复）由 [`may_deliver_external`] 按这条标记放行，
//! 不信前端或 sidecar。纯判定在 [`super::handoff_rules`]。

use super::constants::{
    AUDIT_KIND_INTAKE, AUDIT_REASON_ACCEPTED, BASIS_PATH_INTAKE, DECIDED_BY_SELF,
    SOURCE_ACTOR_SEPARATOR,
};
use super::decide::{ensure_pending, issue_description, issue_title, source_actor, Decider};
use super::handoff_constants::{
    BASIS_RULE_USER_HANDOFF, EXTERNAL_ESCALATION_APPROVABLE, HANDOFF_DENIED_MESSAGE,
    HANDOFF_SOURCES,
};
use super::handoff_rules::{handoff_thread, handoff_tier, may_handoff, reviewer_is_human};
use super::store::{self, event_kind};
use super::types::{IntakeAcceptInput, IntakeSource, IntakeState, IntakeStrength};
use crate::issues::audit;
use crate::issues::codes::{IssueError, IssueResult, ISSUE_ACTOR_NOT_SELF};
use crate::issues::constants::{history_kind as hk, HISTORY_ACTOR_SELF, LINK_VALUE_MAX_CHARS};
use crate::issues::delivery;
use crate::issues::mandate::{self, Actor, Basis, Grant, Policy};
use crate::issues::message;
use crate::issues::model::{Activity, AssigneeKind, DeliveryKind, LinkKind, Phase, ReviewerKind};
use crate::issues::rows::{self, add_history};
use crate::issues::store::new_id;
use crate::issues::team_platform::{self, AcceptSync};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

/// 这条待接入上有没有宿主落库的 `trigger_ref` 事件（同事请我的 Agent 处理）。
pub fn has_trigger_ref(conn: &Connection, intake_id: &str) -> IssueResult<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM issue_intake_event WHERE intake_id = ?1 AND kind = ?2 LIMIT 1",
            params![intake_id, event_kind::TRIGGER_REF],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

/// 命令层在事务外备好的附加项。
#[derive(Debug, Clone, Copy, Default)]
pub struct HandoffExtras<'a> {
    /// 负责人选「新开对话」时命令层已建好的对话 id。
    pub new_thread: Option<&'a str>,
    /// 回拉的 `thread_followup` 评论段（已包好边界，见 [`super::followup_comments::render`]），
    /// 追加到首条消息末尾。
    pub followup: Option<&'a str>,
}

/// 接入外部待办并交给 Agent，返回新任务 id。负责人是自己时走 `decide::accept`，不到这里。
pub fn accept(
    conn: &mut Connection,
    intake_id: &str,
    input: &IntakeAcceptInput,
    decider: Decider,
    extras: HandoffExtras<'_>,
    policy: &Policy,
    now: i64,
) -> IssueResult<String> {
    let new_thread = extras.new_thread;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let row = store::get(&tx, intake_id)?;
    ensure_pending(&row)?;
    if !may_handoff(row.item.source, has_trigger_ref(&tx, intake_id)?, decider) {
        return Err(IssueError::new(
            ISSUE_ACTOR_NOT_SELF,
            HANDOFF_DENIED_MESSAGE,
        ));
    }
    reviewer_is_human(input)?;
    let tier = handoff_tier(input.max_tier, row.item.cap_tier)?;
    let thread = handoff_thread(input, new_thread)?;
    let issue_id = new_id();
    let title = issue_title(&row, input);
    tx.execute(
        "INSERT INTO issue (id, title, description, acceptance, priority, source, assignee_kind,
             assignee_thread_id, reviewer_kind, merge_on_accept, phase, activity, activity_at,
             created_at, updated_at, type)
         VALUES (?1, ?2, ?3, '', 0, ?4, ?5, ?6, ?7, 0, ?8, ?9, ?10, ?10, ?10, ?11)",
        params![
            issue_id,
            title,
            issue_description(&row),
            row.item.source.issue_source().as_str(),
            AssigneeKind::Agent.as_str(),
            thread,
            ReviewerKind::Human.as_str(),
            Phase::Open.as_str(),
            Activity::Queued.as_str(),
            now,
            super::decide::issue_type_text(&row, input)
        ],
    )?;
    let link: String = row
        .item
        .link
        .trim()
        .chars()
        .take(LINK_VALUE_MAX_CHARS)
        .collect();
    for (kind, value) in [(LinkKind::External, &link), (LinkKind::Thread, &thread)] {
        tx.execute(
            "INSERT OR IGNORE INTO issue_link (issue_id, kind, value) VALUES (?1, ?2, ?3)",
            params![issue_id, kind.as_str(), value],
        )?;
    }
    add_history(&tx, &issue_id, HISTORY_ACTOR_SELF, hk::CREATED, &title, now)?;
    // Q307：交给 Agent 时只认本人接入前明确选的同步平台，不套默认值（默认值只在 `decide::accept`）；
    // Q302 先路由、后收养；0.4.7 §5.3 外部平台条目接上同步。只属于团队版，Me 档是空实现。
    let sync = AcceptSync {
        issue_id: &issue_id,
        intake_id,
        source: row.item.source,
        link: &link,
        reply_to: row.reply_to.as_deref(),
        now,
    };
    team_platform::on_handoff(&tx, &sync, input.sync_routes.as_deref())?;
    let actor = source_actor(&row);
    let mandate = mandate::grant(
        &tx,
        &issue_id,
        &Grant {
            explicit: row.item.strength == IntakeStrength::Explicit,
            max_tier: tier,
            basis: Basis {
                path: BASIS_PATH_INTAKE.to_owned(),
                rule: BASIS_RULE_USER_HANDOFF.to_owned(),
                initiator: actor.encode(),
            },
            actor,
            scope_note: row
                .item
                .suggested_scope
                .clone()
                .unwrap_or_else(|| title.clone()),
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
    store::add_event(&tx, intake_id, event_kind::USER_HANDOFF, &issue_id, now)?;
    if input.allow_exec {
        crate::issues::exec_cap_release::record(&tx, intake_id, &issue_id, now)?;
    }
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
    let record = rows::get(&tx, &issue_id, now)?.record;
    let mut body = message::initial(
        &record,
        tier,
        crate::issues::untrusted::source_external(&tx, &issue_id),
    );
    if let Some(followup) = extras.followup.filter(|f| !f.is_empty()) {
        body.push_str("\n\n");
        body.push_str(followup);
    }
    delivery::enqueue(
        &tx,
        &Actor::SelfUser,
        &issue_id,
        &thread,
        DeliveryKind::Initial,
        &body,
        now,
    )?;
    add_history(
        &tx,
        &issue_id,
        HISTORY_ACTOR_SELF,
        hk::DISPATCHED,
        &thread,
        now,
    )?;
    tx.commit()?;
    Ok(issue_id)
}

/// 外部交接任务的原始发起人 `<来源>/<发起人>`（取自接入记录，不可变）。要求：本人决定的已接入记录、
/// 有指回这条任务的 `user_handoff` 事件、来源可交接、没有 `trigger_ref`。不是外部交接任务时为 `None`。
pub fn handoff_actor(conn: &Connection, issue_id: &str) -> IssueResult<Option<String>> {
    let found: Option<(String, String, String)> = conn
        .query_row(
            "SELECT i.id, i.source, i.actor FROM issue_intake i
             WHERE i.issue_id = ?1 AND i.state = ?2 AND i.decided_by = ?3
               AND EXISTS(SELECT 1 FROM issue_intake_event e
                          WHERE e.intake_id = i.id AND e.kind = ?4 AND e.detail = ?1)
             ORDER BY i.decided_at, i.id LIMIT 1",
            params![
                issue_id,
                IntakeState::Accepted.as_str(),
                DECIDED_BY_SELF,
                event_kind::USER_HANDOFF
            ],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((intake_id, source, actor)) = found else {
        return Ok(None);
    };
    let allowed = IntakeSource::parse(&source).is_some_and(|s| HANDOFF_SOURCES.contains(&s))
        && !has_trigger_ref(conn, &intake_id)?;
    Ok(allowed.then(|| format!("{source}{SOURCE_ACTOR_SEPARATOR}{actor}")))
}

/// 这条任务是不是「外部来源、本人接入并交给 Agent」的。
pub fn is_external_handoff(conn: &Connection, issue_id: &str) -> IssueResult<bool> {
    Ok(handoff_actor(conn, issue_id)?.is_some())
}

/// 以外部发起人 `who`（`<来源>/<发起人>`）的名义投递是否放行：只放行本人接入并交给 Agent 的
/// 那条任务，且发起人与接入记录一致。其余外部来源一律不行。
pub fn may_deliver_external(conn: &Connection, who: &str, issue_id: &str) -> IssueResult<bool> {
    Ok(handoff_actor(conn, issue_id)?.as_deref() == Some(who))
}

/// 本人能否批准这条任务被拦下的越档动作。外部交接任务受 [`EXTERNAL_ESCALATION_APPROVABLE`] 控制，
/// 其余任务不受影响。
pub fn escalation_approvable(conn: &Connection, issue_id: &str) -> IssueResult<bool> {
    approvable_with(EXTERNAL_ESCALATION_APPROVABLE, conn, issue_id)
}

/// [`escalation_approvable`] 的可测部分：开关由调用方给。
pub fn approvable_with(switch: bool, conn: &Connection, issue_id: &str) -> IssueResult<bool> {
    if switch {
        return Ok(true);
    }
    Ok(!is_external_handoff(conn, issue_id)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::issues::tests::fixtures::{create, db};

    #[test]
    fn plain_issue_is_not_external_handoff() {
        let (_dir, mut conn) = db();
        let issue = create(&mut conn);
        assert!(!is_external_handoff(&conn, &issue.id).unwrap());
        assert_eq!(handoff_actor(&conn, &issue.id).unwrap(), None);
        assert!(!may_deliver_external(&conn, "github/alice", &issue.id).unwrap());
        assert!(escalation_approvable(&conn, &issue.id).unwrap());
        assert!(approvable_with(false, &conn, &issue.id).unwrap());
        assert!(approvable_with(true, &conn, &issue.id).unwrap());
    }

    #[test]
    fn missing_intake_has_no_trigger_ref() {
        let (_dir, conn) = db();
        assert!(!has_trigger_ref(&conn, "nope").unwrap());
    }
}
