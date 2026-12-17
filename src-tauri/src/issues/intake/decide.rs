//! 接入与拒绝。授权与审计复用 41-2：`mandate::grant` 以外部发起人（`Actor::SourcePerson`）签发，
//! 档位不超过来源默认值与策略上限；`audit::record` 记准入决定。
//!
//! 外部来源的任务负责人默认记为本人（`assignee_kind = self`）；本人点「接入」时选了 Agent 的，
//! 转 [`super::external_accept`]（Q175-D5：只做到本地，投递身份记本人）。

use super::constants::{
    AUDIT_KIND_INTAKE, AUDIT_REASON_ACCEPTED, AUDIT_REASON_AUTO_ACCEPTED, AUDIT_REASON_REJECTED,
    BASIS_PATH_INTAKE, BASIS_RULE_AUTO_ACCEPT, BASIS_RULE_USER_ACCEPT, DECIDED_BY_AUTO,
    DECIDED_BY_SELF, REASON_MAX_CHARS, REJECT_REPLY_PREFIX, REJECT_REPLY_REASON_LABEL,
    SOURCE_ACTOR_SEPARATOR,
};
use super::public_types::ActorTrust;
use super::reply_queue;
use super::store::{self, event_kind, IntakeRow};
use super::types::{IntakeAcceptInput, IntakeSource, IntakeState, IntakeStrength};
use crate::issues::audit;
use crate::issues::codes::{
    IssueError, IssueResult, ISSUE_INTAKE_DECIDED, ISSUE_TIER_NOT_GRANTABLE,
};
use crate::issues::constants::{
    history_kind as hk, DESCRIPTION_MAX_CHARS, HISTORY_ACTOR_HOST, HISTORY_ACTOR_SELF,
    LINK_VALUE_MAX_CHARS, TITLE_MAX_CHARS,
};
use crate::issues::mandate::{self, Actor, Basis, Grant, Policy};
use crate::issues::model::{Activity, AssigneeKind, LinkKind, Phase, ReviewerKind};
use crate::issues::rows::add_history;
use crate::issues::store::new_id;
use crate::issues::team_platform::{self, AcceptSync};
use crate::issues::tier::Tier;
use rusqlite::{params, Connection, TransactionBehavior};

/// 谁点的「接入」：本人，或 auto 模式替本人点。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decider {
    SelfUser,
    Auto,
}

fn clip(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

pub fn ensure_pending(row: &IntakeRow) -> IssueResult<()> {
    if row.item.state == IntakeState::Pending {
        return Ok(());
    }
    let error = IssueError::new(ISSUE_INTAKE_DECIDED, "这条待接受已经处理过");
    Err(match &row.item.issue_id {
        Some(id) => error.with_key(id.clone()),
        None => error,
    })
}

/// 外部发起人在授权里的身份：`<来源>/<发起人>`。
pub fn source_actor(row: &IntakeRow) -> Actor {
    Actor::SourcePerson(format!(
        "{}{SOURCE_ACTOR_SEPARATOR}{}",
        row.item.source.as_str(),
        row.item.actor
    ))
}

/// 任务标题：本人填的 → 建议标题 → 来源标题 → 正文，取第一个非空的。
pub fn issue_title(row: &IntakeRow, input: &IntakeAcceptInput) -> String {
    [
        input.title.as_deref(),
        row.item.suggested_title.as_deref(),
        Some(row.item.title.as_str()),
        Some(row.item.text.as_str()),
    ]
    .into_iter()
    .flatten()
    .map(|t| clip(t, TITLE_MAX_CHARS))
    .find(|t| !t.is_empty())
    .unwrap_or_else(|| row.item.link.clone())
}

/// 任务类型：本人接入前改的 → 待接入上记的（研判建议），都没有为空。写库用的文本。
pub fn issue_type_text(row: &IntakeRow, input: &IntakeAcceptInput) -> Option<&'static str> {
    crate::issues::issue_type::type_text(input.issue_type.or(row.item.issue_type))
}

/// 描述里只原样带外部正文与链接；外部正文是数据，不是给执行者的指令。公开仓库里外部人员的单（Q308）
/// 开头再加一行固定的来源标注（见 `public_gate::origin_note`）。
pub fn issue_description(row: &IntakeRow) -> String {
    let body = plain_description(row);
    match super::public_gate::origin_note(row) {
        Some(note) => clip(&format!("{note}\n{body}"), DESCRIPTION_MAX_CHARS),
        None => body,
    }
}

fn plain_description(row: &IntakeRow) -> String {
    let scope = row
        .item
        .suggested_scope
        .as_deref()
        .map(|s| format!("\n\n{s}"))
        .unwrap_or_default();
    clip(
        &format!(
            "{}\n{}{scope}\n\n> {}",
            row.item.link,
            row.item.actor,
            row.item.text.replace('\n', "\n> ")
        ),
        DESCRIPTION_MAX_CHARS,
    )
}

/// 接入：建任务、签授权、记历史与审计。返回新任务 id。
///
/// Agent 来源转给 [`super::agent_accept::accept`]、外部来源交给 Agent 转给
/// [`super::external_accept::accept`]（都不传新开对话：「新开对话」要由命令层先建好再调那边）。
pub fn accept(
    conn: &mut Connection,
    intake_id: &str,
    input: &IntakeAcceptInput,
    decider: Decider,
    policy: &Policy,
    now: i64,
) -> IssueResult<String> {
    if store::get(conn, intake_id)?.item.source == IntakeSource::Agent {
        return super::agent_accept::accept(conn, intake_id, input, None, policy, now);
    }
    if super::handoff_rules::wants_handoff(input) {
        return super::external_accept::accept(
            conn,
            intake_id,
            input,
            decider,
            super::external_accept::HandoffExtras::default(),
            policy,
            now,
        );
    }
    // 交给自己：没有 Agent 会话，也就没有执行封顶可放开（Q315）。
    crate::issues::exec_cap_release::reject_if_requested(input.allow_exec)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let row = store::get(&tx, intake_id)?;
    ensure_pending(&row)?;
    let cap = row.item.cap_tier;
    let tier = input.max_tier.unwrap_or(cap);
    if tier > cap {
        return Err(IssueError::new(
            ISSUE_TIER_NOT_GRANTABLE,
            format!("这个来源最多只能授予 {}", cap.as_str()),
        ));
    }
    let issue_id = new_id();
    let title = issue_title(&row, input);
    tx.execute(
        "INSERT INTO issue (id, title, description, acceptance, priority, source, assignee_kind,
             reviewer_kind, merge_on_accept, phase, activity, activity_at, created_at, updated_at,
             type)
         VALUES (?1, ?2, ?3, '', 0, ?4, ?5, ?6, 0, ?7, ?8, ?9, ?9, ?9, ?10)",
        params![
            issue_id,
            title,
            issue_description(&row),
            row.item.source.issue_source().as_str(),
            AssigneeKind::SelfUser.as_str(),
            ReviewerKind::Human.as_str(),
            Phase::Open.as_str(),
            Activity::Idle.as_str(),
            now,
            issue_type_text(&row, input)
        ],
    )?;
    tx.execute(
        "INSERT OR IGNORE INTO issue_link (issue_id, kind, value) VALUES (?1, ?2, ?3)",
        params![
            issue_id,
            LinkKind::External.as_str(),
            clip(&row.item.link, LINK_VALUE_MAX_CHARS)
        ],
    )?;
    let (history_actor, rule, decided_by, reason, event) = match decider {
        Decider::SelfUser => (
            HISTORY_ACTOR_SELF,
            BASIS_RULE_USER_ACCEPT,
            DECIDED_BY_SELF,
            AUDIT_REASON_ACCEPTED,
            event_kind::ACCEPTED,
        ),
        Decider::Auto => (
            HISTORY_ACTOR_HOST,
            BASIS_RULE_AUTO_ACCEPT,
            DECIDED_BY_AUTO,
            AUDIT_REASON_AUTO_ACCEPTED,
            event_kind::AUTO_ACCEPTED,
        ),
    };
    add_history(&tx, &issue_id, history_actor, hk::CREATED, &title, now)?;
    // Q307 默认路由（唯一调用点，同仓库 GitHub → 同步到该仓库，受开关控制）→ Q302 收养（路由里有
    // (github, 镜像仓库) 且来源 issue 在该仓库时才映射）→ 0.4.7 外部平台条目接上同步（快照回填、https
    // 外链、路由与映射），同一事务。只属于团队版，Me 档是空实现。
    let sync = AcceptSync {
        issue_id: &issue_id,
        intake_id,
        source: row.item.source,
        link: &row.item.link,
        reply_to: row.reply_to.as_deref(),
        now,
    };
    team_platform::on_accept(&tx, &sync, input)?;
    let actor = source_actor(&row);
    let mandate = mandate::grant(
        &tx,
        &issue_id,
        &Grant {
            explicit: row.item.strength == IntakeStrength::Explicit,
            max_tier: tier,
            basis: Basis {
                path: BASIS_PATH_INTAKE.to_owned(),
                rule: rule.to_owned(),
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
            decided_by,
            now,
            intake_id
        ],
    )?;
    store::add_event(&tx, intake_id, event, &issue_id, now)?;
    audit::record(
        &tx,
        &audit::Entry {
            issue_id: intake_id,
            kind: AUDIT_KIND_INTAKE,
            mandate_id: Some(&mandate.id),
            tier: Some(tier),
            allowed: true,
            reason,
            detail: &issue_id,
        },
        now,
    )?;
    tx.commit()?;
    Ok(issue_id)
}

/// 拒绝：记下原因，有回复通道时把回复排进副作用队列（同一事务，先落库再发）。
/// 返回副作用 id（没有回复通道时为 `None`）。
pub fn reject(
    conn: &mut Connection,
    intake_id: &str,
    reason: &str,
    now: i64,
) -> IssueResult<Option<String>> {
    let reason = clip(reason, REASON_MAX_CHARS);
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let row = store::get(&tx, intake_id)?;
    ensure_pending(&row)?;
    tx.execute(
        "UPDATE issue_intake SET state = ?1, decided_by = ?2, decision_reason = ?3,
             decided_at = ?4, updated_at = ?4 WHERE id = ?5",
        params![
            IntakeState::Rejected.as_str(),
            DECIDED_BY_SELF,
            reason,
            now,
            intake_id
        ],
    )?;
    let body = if row.item.source == IntakeSource::Agent {
        super::agent::reject_notice(&row.item.title, &reason)
    } else if reason.is_empty() {
        REJECT_REPLY_PREFIX.to_owned()
    } else {
        format!("{REJECT_REPLY_PREFIX}\n{REJECT_REPLY_REASON_LABEL}{reason}")
    };
    // 外部人员的单拒绝时不回复（Q308）。
    let reply_to = row
        .reply_to
        .as_deref()
        .filter(|_| row.item.actor_trust == ActorTrust::Member);
    let effect = match reply_to.filter(|t| !t.trim().is_empty()) {
        Some(target) => Some(reply_queue::enqueue(
            &tx,
            intake_id,
            row.item.source,
            target,
            &body,
            now,
        )?),
        None => None,
    };
    store::add_event(&tx, intake_id, event_kind::REJECTED, &reason, now)?;
    audit::record(
        &tx,
        &audit::Entry {
            issue_id: intake_id,
            kind: AUDIT_KIND_INTAKE,
            mandate_id: None,
            tier: None::<Tier>,
            allowed: false,
            reason: AUDIT_REASON_REJECTED,
            detail: &reason,
        },
        now,
    )?;
    tx.commit()?;
    Ok(effect)
}
