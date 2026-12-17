//! 读任务行，并顺手算出派生状态。投递失败 / 排队两个事实来自 `issue_delivery`，用子查询带出。
//!
//! 来源链接与接入记录 id（Q175）也是读时推导，不落新列、不加迁移：
//! - `intakeId`：`issue_intake.issue_id` 指回这条任务的接入记录（接入时写下，一条任务至多一条）。
//! - `sourceLink`：那条接入记录的 `link`（Agent 来源的 link 是来源对话 id，不算来源链接）；
//!   没有接入记录时退回任务上 `external` 种类的关联值。两者都没有为 `None`。
//! - `dispatchedBySelf`（Q175-D5）：历史里有 `dispatched` 且 actor = `self` 的一条（本人派发，含本人接入
//!   后交给 Agent 的外部任务）。与授权的发起人无关，越档批准不改变它。
//! - `actorTrust`（Q308）：接入记录上有 `actor_trust` 准入事件的是外部人员的单（列 47）。
//! - `colleague`（Q175-D6）：`issue_colleague_task` 里这条任务的映射，`LEFT JOIN` 带出（列 35 起，列 34 是任务类型）。
//! - `selfStartedAt`（Q322）：`issue.self_started_at`（列 48）；派生时另要求本人负责、没有执行会话、
//!   不是同事派给我的映射（[`self_started`]）。

use super::codes::{IssueError, IssueResult, ISSUE_NOT_FOUND};
use super::colleague::constants::ROLE_ASSIGNEE;
use super::colleague::model::IssueColleagueInfo;
use super::constants::HISTORY_PAGE;
use super::derive::{derive_status, DeriveInput};
use super::model::{
    Activity, AssigneeKind, IssueHistoryEntry, IssueLink, IssueRecord, LinkKind, Outcome, Phase,
    ReviewerKind,
};
use super::store::{parse_enum, parse_opt_enum};
use super::tier::Tier;
use rusqlite::{params, Connection, OptionalExtension, Row};

pub const STATE_PENDING: &str = "pending";
pub const STATE_CLAIMED: &str = "claimed";
pub const STATE_DELIVERED: &str = "delivered";
pub const STATE_FAILED: &str = "failed";
/// 任务结束、停止或对话删除后，还没送出的投递作废。
pub const STATE_DROPPED: &str = "dropped";

const ISSUE_SELECT: &str = "SELECT i.id, i.title, i.description, i.acceptance, i.priority,
        i.due_at, i.source, i.assignee_kind, i.assignee_thread_id, i.reviewer_kind,
        i.reviewer_thread_id, i.merge_on_accept, i.phase, i.activity, i.activity_at, i.reply_at,
        i.question, i.escalation_tier, i.escalation_detail, i.host_restarted, i.stopped,
        i.ended_by, i.outcome, i.end_reason, i.ended_at, i.delivered_seq, i.created_at,
        i.updated_at, i.accepted,
        EXISTS(SELECT 1 FROM issue_delivery d WHERE d.issue_id = i.id AND d.state = 'failed'),
        EXISTS(SELECT 1 FROM issue_delivery d WHERE d.issue_id = i.id
               AND d.state IN ('pending', 'claimed')),
        (SELECT k.id FROM issue_intake k WHERE k.issue_id = i.id
               ORDER BY k.decided_at, k.id LIMIT 1),
        COALESCE(
            (SELECT NULLIF(k.link, '') FROM issue_intake k
                   WHERE k.issue_id = i.id AND k.source <> 'agent'
                   ORDER BY k.decided_at, k.id LIMIT 1),
            (SELECT NULLIF(l.value, '') FROM issue_link l
                   WHERE l.issue_id = i.id AND l.kind = 'external'
                   ORDER BY l.value LIMIT 1)),
        EXISTS(SELECT 1 FROM issue_history h WHERE h.issue_id = i.id
               AND h.kind = 'dispatched' AND h.actor = 'self'),
        i.type,
        c.share_uuid, c.request_id, c.role, c.assignee_user_uuid, c.assignee_display, c.status,
        c.status_at, c.reason, c.reason_code, c.suggest_user_uuid, c.submitted_summary,
        c.started_at,
        EXISTS(SELECT 1 FROM issue_intake k JOIN issue_intake_event x ON x.intake_id = k.id
               WHERE k.issue_id = i.id AND x.kind = 'actor_trust'),
        i.self_started_at
     FROM issue i LEFT JOIN issue_colleague_task c ON c.issue_id = i.id";

/// 列 35 起的同事派任务映射（列 34 是 D3 的 `i.type`）；没有映射时 `share_uuid` 为 NULL。
fn colleague_of(row: &Row<'_>) -> rusqlite::Result<Option<IssueColleagueInfo>> {
    let Some(share_uuid) = row.get::<_, Option<String>>(35)? else {
        return Ok(None);
    };
    Ok(Some(IssueColleagueInfo {
        share_uuid,
        request_id: row.get(36)?,
        role: row.get(37)?,
        assignee_user_uuid: row.get(38)?,
        assignee_display: row.get(39)?,
        status: row.get(40)?,
        status_at: row.get(41)?,
        reason: row.get(42)?,
        reason_code: row.get(43)?,
        suggest_user_uuid: row.get(44)?,
        submitted_summary: row.get(45)?,
        started_at: row.get(46)?,
    }))
}

/// 派生用的「本人开始做」：记了开始时间、本人负责、没有执行会话、不是同事派给我的映射
/// （接收方自有 `started_at`）。清除路径漏清时靠这里兜底。
pub fn self_started(
    self_started_at: Option<i64>,
    assignee_kind: AssigneeKind,
    assignee_thread_id: Option<&str>,
    colleague: Option<&IssueColleagueInfo>,
) -> bool {
    self_started_at.is_some()
        && assignee_kind == AssigneeKind::SelfUser
        && assignee_thread_id.is_none()
        && colleague.is_none_or(|c| c.role != ROLE_ASSIGNEE)
}

/// 宿主内部用的完整行：比对外的记录多了「验收已通过」。
#[derive(Debug, Clone)]
pub struct IssueRow {
    pub record: IssueRecord,
    pub accepted: bool,
}

fn map_row(row: &Row<'_>, now: i64) -> rusqlite::Result<IssueRow> {
    let phase = parse_enum(&row.get::<_, String>(12)?, 12, Phase::parse)?;
    let activity = parse_enum(&row.get::<_, String>(13)?, 13, Activity::parse)?;
    let reviewer_kind = parse_enum(&row.get::<_, String>(9)?, 9, ReviewerKind::parse)?;
    let question: Option<String> = row.get(16)?;
    let escalation_tier = parse_opt_enum(row.get(17)?, 17, Tier::parse)?;
    let accepted: bool = row.get(28)?;
    let assignee_kind = parse_enum(&row.get::<_, String>(7)?, 7, AssigneeKind::parse)?;
    let assignee_thread_id: Option<String> = row.get(8)?;
    let colleague = colleague_of(row)?;
    let self_started_at: Option<i64> = row.get(48)?;
    let input = DeriveInput {
        phase,
        activity,
        activity_at: row.get(14)?,
        reply_at: row.get(15)?,
        has_question: question.is_some(),
        has_escalation: escalation_tier.is_some(),
        reviewer: reviewer_kind,
        accepted,
        failed_delivery: row.get(29)?,
        pending_delivery: row.get(30)?,
        remote_assignee: assignee_kind == AssigneeKind::Colleague,
        self_started: self_started(
            self_started_at,
            assignee_kind,
            assignee_thread_id.as_deref(),
            colleague.as_ref(),
        ),
    };
    let status = derive_status(&input, now);
    Ok(IssueRow {
        record: IssueRecord {
            id: row.get(0)?,
            title: row.get(1)?,
            description: row.get(2)?,
            acceptance: row.get(3)?,
            priority: row.get(4)?,
            due_at: row.get(5)?,
            source: row.get(6)?,
            issue_type: super::issue_type::read_type(row.get(34)?),
            source_link: row.get(32)?,
            intake_id: row.get(31)?,
            dispatched_by_self: row.get(33)?,
            assignee_kind,
            assignee_thread_id,
            reviewer_kind,
            reviewer_thread_id: row.get(10)?,
            merge_on_accept: row.get(11)?,
            phase,
            activity,
            activity_at: input.activity_at,
            reply_at: input.reply_at,
            question,
            escalation_tier,
            escalation_detail: row.get(18)?,
            host_restarted: row.get(19)?,
            stopped: row.get(20)?,
            ended_by: row.get(21)?,
            outcome: parse_opt_enum(row.get(22)?, 22, Outcome::parse)?,
            end_reason: row.get(23)?,
            ended_at: row.get(24)?,
            delivered_seq: row.get(25)?,
            created_at: row.get(26)?,
            updated_at: row.get(27)?,
            status,
            colleague,
            actor_trust: super::intake::store::trust_of(row.get(47)?),
            self_started_at,
        },
        accepted,
    })
}

pub fn find(conn: &Connection, id: &str, now: i64) -> IssueResult<Option<IssueRow>> {
    Ok(conn
        .query_row(&format!("{ISSUE_SELECT} WHERE i.id = ?1"), [id], |row| {
            map_row(row, now)
        })
        .optional()?)
}

pub fn get(conn: &Connection, id: &str, now: i64) -> IssueResult<IssueRow> {
    find(conn, id, now)?
        .ok_or_else(|| IssueError::new(ISSUE_NOT_FOUND, format!("任务 {id} 不存在")))
}

fn query(
    conn: &Connection,
    filter: &str,
    args: &[&dyn rusqlite::ToSql],
    now: i64,
) -> IssueResult<Vec<IssueRow>> {
    let mut stmt = conn.prepare(&format!(
        "{ISSUE_SELECT} {filter} ORDER BY i.priority DESC, i.created_at DESC"
    ))?;
    let rows = stmt.query_map(args, |row| map_row(row, now))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// 全部任务；`open_only` 时只列未结束的。
pub fn list(conn: &Connection, open_only: bool, now: i64) -> IssueResult<Vec<IssueRecord>> {
    let filter = if open_only {
        "WHERE i.phase = 'open'"
    } else {
        ""
    };
    Ok(query(conn, filter, &[], now)?
        .into_iter()
        .map(|row| row.record)
        .collect())
}

/// 派给这些会话之一、还没结束的任务。
pub fn open_for_threads(
    conn: &Connection,
    threads: &[String],
    now: i64,
) -> IssueResult<Vec<IssueRow>> {
    let mut found = Vec::new();
    for thread in threads {
        found.extend(query(
            conn,
            "WHERE i.phase = 'open' AND i.assignee_thread_id = ?1",
            &[thread as &dyn rusqlite::ToSql],
            now,
        )?);
    }
    Ok(found)
}

pub fn links(conn: &Connection, issue_id: &str) -> IssueResult<Vec<IssueLink>> {
    let mut stmt = conn.prepare(
        "SELECT kind, value, deleted FROM issue_link WHERE issue_id = ?1 ORDER BY kind, value",
    )?;
    let rows = stmt.query_map([issue_id], |row| {
        Ok(IssueLink {
            kind: parse_enum(&row.get::<_, String>(0)?, 0, LinkKind::parse)?,
            value: row.get(1)?,
            deleted: row.get(2)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn history(conn: &Connection, issue_id: &str) -> IssueResult<Vec<IssueHistoryEntry>> {
    let mut stmt = conn.prepare(
        "SELECT id, at, actor, kind, text FROM issue_history WHERE issue_id = ?1
         ORDER BY at DESC, rowid DESC LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![issue_id, HISTORY_PAGE as i64], |row| {
        Ok(IssueHistoryEntry {
            id: row.get(0)?,
            at: row.get(1)?,
            actor: row.get(2)?,
            kind: row.get(3)?,
            text: row.get(4)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// 只追加的历史。`actor` 是 `self` / `host` / `agent:<thread>`。
pub fn add_history(
    conn: &Connection,
    issue_id: &str,
    actor: &str,
    kind: &str,
    text: &str,
    now: i64,
) -> IssueResult<()> {
    conn.execute(
        "INSERT INTO issue_history (id, issue_id, at, actor, kind, text)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![super::store::new_id(), issue_id, now, actor, kind, text],
    )?;
    Ok(())
}

/// 以调用方给的确定性 `id` 追加一条历史；同一 `id` 已存在时不写，返回 `false`（幂等）。
pub fn add_history_once(
    conn: &Connection,
    id: &str,
    issue_id: &str,
    actor: &str,
    kind: &str,
    text: &str,
    at: i64,
) -> IssueResult<bool> {
    let inserted = conn.execute(
        "INSERT OR IGNORE INTO issue_history (id, issue_id, at, actor, kind, text)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, issue_id, at, actor, kind, text],
    )?;
    Ok(inserted == 1)
}
