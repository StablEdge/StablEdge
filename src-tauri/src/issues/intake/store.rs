//! 待接入记录的读写：入列（确定性 id 去重）、列表、单条、准入事件（只追加）、游标。

use super::agent_types::{AgentIntakeSuggestion, IntakeAssignee};
use super::constants::{DECIDED_BY_HOST, LIST_PAGE};
use super::public_types::ActorTrust;
use super::types::{
    IntakeEvidence, IntakeItem, IntakeRuleVerdict, IntakeSource, IntakeState, IntakeStrength,
    IntakeSuggestion, JudgeState, SideEffectState,
};
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INTAKE_NOT_FOUND};
use crate::issues::model::ReviewerKind;
use crate::issues::store::{new_id, parse_enum, parse_opt_enum};
use crate::issues::tier;
use rusqlite::{params, Connection, OptionalExtension, Row};

/// 准入事件的种类（`issue_intake_event.kind`）。
pub mod event_kind {
    pub const QUEUED: &str = "queued";
    pub const JUDGED: &str = "judged";
    pub const JUDGE_FAILED: &str = "judge_failed";
    /// 研判失败但可延后（可重试或配置类码）：保持排队。detail 同 `judge_failed`：只有码与截断文本。
    pub const JUDGE_DEFERRED: &str = "judge_deferred";
    /// 本人点「重新研判」；延后计数从这里重新算。detail 为空。
    pub const JUDGE_RETRY: &str = "judge_retry";
    /// observe 模式：本来会自动接入；detail 带建议标题与范围。
    pub const WOULD_ACCEPT: &str = "would_accept";
    pub const ACCEPTED: &str = "accepted";
    pub const AUTO_ACCEPTED: &str = "auto_accepted";
    pub const REJECTED: &str = "rejected";
    /// 本人拒绝后又在派任务卡上点「接受」（Q175-D9）：从 rejected 改回待处理，紧接着接入。detail 为空。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const REOPENED: &str = "reopened";
    /// 同事请我的 Agent 处理：detail 是 `trigger_ref` JSON（只有 trigger_type / share_uuid /
    /// request_id 三个标识，不含正文）。
    pub const TRIGGER_REF: &str = "trigger_ref";
    /// 本人点「接入」并交给 Agent（Q175-D5）：detail 是任务 id。外部发起人名义的投递凭它放行。
    pub const USER_HANDOFF: &str = "user_handoff";
    /// Agent 新建待办时定下的建议同步路由（Q307）：detail 是路由 JSON 数组，空数组为内置。
    pub const SYNC_ROUTE: &str = crate::issues::sync_shared::route::INTAKE_EVENT_SYNC_ROUTE;
    /// 公开仓库外部人员在有待接入的 issue 下没 @ 我的评论，并进那一行（审查遗留 #2）：
    /// detail 只有 comment_id，不存正文；同一条评论只记一次。
    pub const THREAD_FOLLOWUP: &str = "thread_followup";
    /// 外部任务执行封顶手动值（Q315）允许 / 不允许 / 清除，detail 是任务 id；只追加，取最新一条。
    pub const EXEC_CAP: &str = "exec_cap";
    pub const EXEC_CAP_REVOKED: &str = "exec_cap_revoked";
    pub const EXEC_CAP_CLEARED: &str = "exec_cap_cleared";
    /// 外部平台来源（0.4.7 P5）：宿主把待处理行标为 rejected、`decided_by=host`；detail 是下面两个原因之一。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const HOST_VOIDED: &str = "host_voided";
    /// 同一条外部条目内容变了，新行已进待接受；平台侧已结束（完成 / 撤销 / 已处理）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const REASON_SUPERSEDED: &str = "superseded";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const REASON_EXPIRED: &str = "expired";
    /// 外部审批在本机同意 / 拒绝后已在平台生效（0.4.7 P6）：待处理行同样标 rejected、
    /// `decided_by=host`、`decision_reason` 记 [`REASON_EXT_DECIDED`]；detail 是 approve / reject / other
    /// （other = 已被别人处理或平台没给出结果）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const EXT_DECIDED: &str = "ext_decided";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const REASON_EXT_DECIDED: &str = "ext_decided";
}

/// 新入列的一行（已经过第一层）。
pub struct NewIntake<'a> {
    pub id: &'a str,
    pub source: IntakeSource,
    pub link: &'a str,
    pub external_thread_id: &'a str,
    pub comment_id: &'a str,
    pub updated_at: i64,
    pub actor: &'a str,
    /// 发起人显示名（只用于界面）；没有时为 `None`。
    pub actor_display: Option<&'a str>,
    pub actor_is_bot: bool,
    pub directed: bool,
    pub strength: IntakeStrength,
    pub title: &'a str,
    pub text: &'a str,
    /// 发送人附言，与正文分开存。
    pub note: Option<&'a str>,
    pub reply_to: Option<&'a str>,
    pub cap_tier: tier::Tier,
    /// 外部触发排队等研判（`Pending`）；Agent 来源不研判，直接记 `Done`。
    pub judge_state: JudgeState,
}

/// 入列；同一触发 id 已存在时返回 `false`，什么都不改。
pub fn insert(conn: &Connection, row: &NewIntake<'_>, now: i64) -> IssueResult<bool> {
    let inserted = conn.execute(
        "INSERT OR IGNORE INTO issue_intake (id, source, link, external_thread_id, comment_id,
             external_updated_at, actor, actor_is_bot, directed, strength, title, text, reply_to,
             state, judge_state, suggestion, cap_tier, created_at, updated_at, actor_display, note)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17,
             ?18, ?18, ?19, ?20)",
        params![
            row.id,
            row.source.as_str(),
            row.link,
            row.external_thread_id,
            row.comment_id,
            row.updated_at,
            row.actor,
            row.actor_is_bot,
            row.directed,
            row.strength.as_str(),
            row.title,
            row.text,
            row.reply_to,
            IntakeState::Pending.as_str(),
            row.judge_state.as_str(),
            IntakeSuggestion::Unknown.as_str(),
            row.cap_tier.as_str(),
            now,
            row.actor_display,
            row.note
        ],
    )?;
    Ok(inserted > 0)
}

pub fn add_event(
    conn: &Connection,
    intake_id: &str,
    kind: &str,
    detail: &str,
    now: i64,
) -> IssueResult<()> {
    conn.execute(
        "INSERT INTO issue_intake_event (id, intake_id, at, kind, detail)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![new_id(), intake_id, now, kind, detail],
    )?;
    Ok(())
}

#[cfg(test)]
pub fn count_events(conn: &Connection, intake_id: &str, kind: &str) -> IssueResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM issue_intake_event WHERE intake_id = ?1 AND kind = ?2",
        params![intake_id, kind],
        |row| row.get(0),
    )?)
}

/// 回复列（25～27）看「给来源的那一句」：拒绝通知（`EFFECT_KIND_REJECT_NOTICE`）或接入回执
/// （`EFFECT_KIND_INTAKE_RECEIPT`，Q301：发送失败后在待接入详情里手动重试）。一条待接入只会是拒绝或接入
/// 之一，两种不会同时出现。完成回写（Q175-D4）在任务详情里另看，不进这里的「回复状态」。
pub(super) const SELECT: &str = "SELECT i.id, i.source, i.link, i.external_thread_id, i.actor,
        i.actor_is_bot, i.directed, i.strength, i.title, i.text, i.state, i.judge_state,
        i.suggestion, i.suggested_title, i.suggested_scope, i.evidence_json, i.rules_json,
        i.would_accept, i.cap_tier, i.issue_id, i.decided_by, i.decision_reason, i.decided_at,
        i.created_at, i.updated_at,
        (SELECT e.state FROM issue_side_effect e WHERE e.intake_id = i.id
            AND e.kind IN ('reject_notice', 'intake_receipt') ORDER BY e.created_at DESC LIMIT 1),
        (SELECT e.attempts FROM issue_side_effect e WHERE e.intake_id = i.id
            AND e.kind IN ('reject_notice', 'intake_receipt') ORDER BY e.created_at DESC LIMIT 1),
        (SELECT e.id FROM issue_side_effect e WHERE e.intake_id = i.id
            AND e.kind IN ('reject_notice', 'intake_receipt') ORDER BY e.created_at DESC LIMIT 1),
        i.reply_to,
        a.origin_thread_id, a.origin_workspace_uuid, a.description, a.acceptance, a.priority,
        a.due_at, a.assignee, a.assignee_thread_id, a.reviewer_kind, a.reviewer_thread_id,
        i.actor_display, i.note,
        (SELECT CASE WHEN json_valid(v.detail) THEN json_extract(v.detail, '$.code') END
            FROM issue_intake_event v
            WHERE v.intake_id = i.id AND v.kind IN ('judge_failed', 'judge_deferred')
            ORDER BY v.rowid DESC LIMIT 1),
        EXISTS(SELECT 1 FROM issue_intake_event t WHERE t.intake_id = i.id AND t.kind = 'trigger_ref'),
        i.type,
        (SELECT s.detail FROM issue_intake_event s WHERE s.intake_id = i.id AND s.kind = 'sync_route'
            ORDER BY s.rowid DESC LIMIT 1),
        EXISTS(SELECT 1 FROM issue_intake_event x WHERE x.intake_id = i.id AND x.kind = 'actor_trust'),
        (SELECT CASE WHEN json_valid(k.detail) THEN json_extract(k.detail, '$.actor_key') END
            FROM issue_intake_event k WHERE k.intake_id = i.id AND k.kind = 'actor_trust'
            ORDER BY k.rowid LIMIT 1)
     FROM issue_intake i LEFT JOIN issue_intake_agent a ON a.intake_id = i.id";

/// Agent 来源的建议（`issue_intake_agent` 没有这一行时为 `None`）。列从 29 开始。
fn map_agent(row: &Row<'_>) -> rusqlite::Result<Option<AgentIntakeSuggestion>> {
    let Some(origin_thread_id) = row.get::<_, Option<String>>(29)? else {
        return Ok(None);
    };
    Ok(Some(AgentIntakeSuggestion {
        origin_thread_id,
        origin_workspace_uuid: row.get(30)?,
        description: row.get(31)?,
        acceptance: row.get(32)?,
        priority: row.get(33)?,
        due_at: row.get(34)?,
        assignee: parse_enum(&row.get::<_, String>(35)?, 35, IntakeAssignee::parse)?,
        assignee_thread_id: row.get(36)?,
        reviewer_kind: parse_enum(&row.get::<_, String>(37)?, 37, ReviewerKind::parse)?,
        reviewer_thread_id: row.get(38)?,
        // Q307：Agent 建议的同步路由记在 `sync_route` 事件里（列 44），没有或解不开为内置。
        sync_routes: row
            .get::<_, Option<String>>(44)?
            .map(json_list::<crate::issues::sync_shared::route::IssueSyncRoute>)
            .unwrap_or_default(),
    }))
}

/// 宿主内部用的完整行：比对外的多了回复目标。
#[derive(Debug, Clone)]
pub struct IntakeRow {
    pub item: IntakeItem,
    pub reply_to: Option<String>,
    /// `actor_trust` 事件里的发起人身份（列 46，`id:<n>` / `login:<x>`）；内部人员为 `None`。
    pub actor_key: Option<String>,
}

/// 有 `actor_trust` 准入事件（字面值同 `public_constants::EVENT_KIND_ACTOR_TRUST`）即外部人员。
pub(crate) fn trust_of(external: bool) -> ActorTrust {
    if external {
        ActorTrust::External
    } else {
        ActorTrust::Member
    }
}

fn json_list<T: serde::de::DeserializeOwned>(raw: String) -> Vec<T> {
    serde_json::from_str(&raw).unwrap_or_default()
}

pub(super) fn map_row(row: &Row<'_>) -> rusqlite::Result<IntakeRow> {
    let source = parse_enum(&row.get::<_, String>(1)?, 1, IntakeSource::parse)?;
    Ok(IntakeRow {
        item: IntakeItem {
            id: row.get(0)?,
            source,
            link: row.get(2)?,
            external_thread_id: row.get(3)?,
            actor: row.get(4)?,
            actor_display: row.get(39)?,
            actor_is_bot: row.get(5)?,
            directed: row.get(6)?,
            strength: parse_enum(&row.get::<_, String>(7)?, 7, IntakeStrength::parse)?,
            title: row.get(8)?,
            text: row.get(9)?,
            note: row.get(40)?,
            issue_type: crate::issues::issue_type::read_type(row.get(43)?),
            judge_error_code: row.get(41)?,
            state: parse_enum(&row.get::<_, String>(10)?, 10, IntakeState::parse)?,
            judge_state: parse_enum(&row.get::<_, String>(11)?, 11, JudgeState::parse)?,
            suggestion: parse_enum(&row.get::<_, String>(12)?, 12, IntakeSuggestion::parse)?,
            suggested_title: row.get(13)?,
            suggested_scope: row.get(14)?,
            evidence: json_list::<IntakeEvidence>(row.get(15)?),
            rules: json_list::<IntakeRuleVerdict>(row.get(16)?),
            would_accept: row.get(17)?,
            cap_tier: tier::parse_column(&row.get::<_, String>(18)?, 18)?,
            issue_id: row.get(19)?,
            decided_by: row.get(20)?,
            decision_reason: row.get(21)?,
            decided_at: row.get(22)?,
            created_at: row.get(23)?,
            updated_at: row.get(24)?,
            reply_state: parse_opt_enum(row.get(25)?, 25, SideEffectState::parse)?,
            reply_attempts: row.get::<_, Option<i64>>(26)?.unwrap_or(0),
            reply_effect_id: row.get(27)?,
            agent: map_agent(row)?,
            handoff_allowed: super::handoff_rules::handoff_allowed(source, row.get(42)?),
            actor_trust: trust_of(row.get(45)?),
            // 读时算（`service::with_quiet` / `ext_summary::attach`）；这里先按不折叠、没有摘要。
            notify_quiet: false,
            ext: None,
        },
        reply_to: row.get(28)?,
        actor_key: row.get(46)?,
    })
}

pub fn find(conn: &Connection, id: &str) -> IssueResult<Option<IntakeRow>> {
    Ok(conn
        .query_row(&format!("{SELECT} WHERE i.id = ?1"), [id], map_row)
        .optional()?)
}

pub fn get(conn: &Connection, id: &str) -> IssueResult<IntakeRow> {
    find(conn, id)?
        .ok_or_else(|| IssueError::new(ISSUE_INTAKE_NOT_FOUND, format!("待接受记录 {id} 不存在")))
}

/// 列表：待处理在前，其余按时间倒序；`pending_only` 只列待处理（只有测试用，生产走 [`list_rows`]）。
#[cfg(test)]
pub fn list(conn: &Connection, pending_only: bool) -> IssueResult<Vec<IntakeItem>> {
    let rows = list_rows(conn, pending_only)?;
    Ok(rows.into_iter().map(|r| r.item).collect())
}

/// 同 `list`，带上宿主内部字段（发起人身份）给读时折叠用；宿主作废的行（`decided_by=host`）不列，另见 [`super::voided`]。
pub fn list_rows(conn: &Connection, pending_only: bool) -> IssueResult<Vec<IntakeRow>> {
    let filter = if pending_only {
        "AND i.state = 'pending'"
    } else {
        ""
    };
    let mut stmt = conn.prepare(&format!(
        "{SELECT} WHERE COALESCE(i.decided_by, '') <> ?2 {filter}
         ORDER BY (i.state = 'pending') DESC, i.created_at DESC LIMIT ?1"
    ))?;
    let rows = stmt.query_map(params![LIST_PAGE, DECIDED_BY_HOST], map_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// 待处理里外部人员的单：来源与 `actor_trust` 事件里的发起人身份（算折叠条数用，不受分页限制）。
pub fn pending_external_keys(
    conn: &Connection,
) -> IssueResult<Vec<(IntakeSource, Option<String>)>> {
    let mut stmt = conn.prepare(
        "SELECT i.source, (SELECT CASE WHEN json_valid(k.detail)
                 THEN json_extract(k.detail, '$.actor_key') END
                 FROM issue_intake_event k WHERE k.intake_id = i.id AND k.kind = 'actor_trust'
                 ORDER BY k.rowid LIMIT 1)
         FROM issue_intake i
         WHERE i.state = 'pending' AND EXISTS(SELECT 1 FROM issue_intake_event x
             WHERE x.intake_id = i.id AND x.kind = 'actor_trust')",
    )?;
    let rows = stmt.query_map([], |row| {
        let source = parse_enum(&row.get::<_, String>(0)?, 0, IntakeSource::parse)?;
        Ok((source, row.get(1)?))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn pending_count(conn: &Connection) -> IssueResult<u32> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM issue_intake WHERE state = 'pending'",
        [],
        |row| row.get(0),
    )?;
    Ok(u32::try_from(count).unwrap_or(u32::MAX))
}

/// 来源游标（毫秒）；没拉过返回 `None`。
pub fn cursor(conn: &Connection, source_key: &str) -> IssueResult<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT cursor_ms FROM issue_intake_cursor WHERE source_key = ?1",
            [source_key],
            |row| row.get(0),
        )
        .optional()?)
}

/// 推进游标；只前进不后退（回退只发生在读取时，见 `poller`）。
pub fn advance_cursor(conn: &Connection, source_key: &str, to: i64, now: i64) -> IssueResult<()> {
    conn.execute(
        "INSERT INTO issue_intake_cursor (source_key, cursor_ms, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(source_key) DO UPDATE SET
             cursor_ms = MAX(cursor_ms, excluded.cursor_ms), updated_at = excluded.updated_at",
        params![source_key, to, now],
    )?;
    Ok(())
}
