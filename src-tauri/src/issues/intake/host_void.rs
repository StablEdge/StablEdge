//! 宿主作废待接入行（0.4.7 P5，决策 1B）：外部平台条目内容变了（`superseded`）或平台侧已结束
//! （`expired`）时，把**仍待处理**的那一行标为 `rejected`、`decided_by = host`，记一条
//! [`event_kind::HOST_VOIDED`] 准入事件（detail 只有原因）与一条审计。
//!
//! - 只改 `state='pending'` 的行，旧行永不删除；本人已接受 / 已拒绝的行不动。
//! - 本人不能手动恢复宿主作废的行（同事派任务卡的「改回待处理」、各接入入口都拒，
//!   `ISSUE_INTAKE_DECIDED`）：下一轮全量比对会按平台当前内容重新生成待接受行。
//! - 去重：作废过的行仍占着原触发 id；同一内容再进来时 `comment_id` 带上代数（[`voided_count`]），
//!   生成新 id、新行，旧行的状态、`decided_by`、原因都不变（见 `platform::ext_trigger`）。

use super::constants::{AUDIT_KIND_INTAKE, DECIDED_BY_HOST};
use super::store::{add_event, event_kind};
use super::types::IntakeState;
use crate::issues::audit;
use crate::issues::codes::IssueResult;
use rusqlite::{params, Connection, OptionalExtension};

/// 作废一条仍待处理的行；不是待处理（已被本人或宿主处理）返回 `false`，什么都不改。
pub fn void_pending(
    conn: &Connection,
    intake_id: &str,
    reason: &str,
    now: i64,
) -> IssueResult<bool> {
    close_pending(
        conn,
        intake_id,
        reason,
        event_kind::HOST_VOIDED,
        reason,
        now,
    )
}

/// 外部审批在本机同意 / 拒绝后已在平台生效（0.4.7 P6）：仍待处理的行同样由宿主标 rejected，
/// 原因 [`event_kind::REASON_EXT_DECIDED`]，准入事件 [`event_kind::EXT_DECIDED`] 的 detail 是结果
/// （approve / reject / other）。本人同样不能手动恢复（`is_host_voided` 为真）。
pub fn decide_pending(
    conn: &Connection,
    intake_id: &str,
    outcome: &str,
    now: i64,
) -> IssueResult<bool> {
    close_pending(
        conn,
        intake_id,
        event_kind::REASON_EXT_DECIDED,
        event_kind::EXT_DECIDED,
        outcome,
        now,
    )
}

fn close_pending(
    conn: &Connection,
    intake_id: &str,
    reason: &str,
    event: &str,
    detail: &str,
    now: i64,
) -> IssueResult<bool> {
    let changed = conn.execute(
        "UPDATE issue_intake SET state = ?1, decided_by = ?2, decision_reason = ?3,
             decided_at = ?4, updated_at = ?4 WHERE id = ?5 AND state = ?6",
        params![
            IntakeState::Rejected.as_str(),
            DECIDED_BY_HOST,
            reason,
            now,
            intake_id,
            IntakeState::Pending.as_str()
        ],
    )?;
    if changed == 0 {
        return Ok(false);
    }
    add_event(conn, intake_id, event, detail, now)?;
    audit::record(
        conn,
        &audit::Entry {
            issue_id: intake_id,
            kind: AUDIT_KIND_INTAKE,
            mandate_id: None,
            tier: None,
            allowed: false,
            reason,
            detail: event,
        },
        now,
    )?;
    Ok(true)
}

/// 这一行是不是宿主作废的（`rejected` + `decided_by = host`）。行不存在为 `false`。
pub fn is_host_voided(conn: &Connection, intake_id: &str) -> IssueResult<bool> {
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT state, decided_by FROM issue_intake WHERE id = ?1",
            [intake_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    Ok(row.is_some_and(|(state, by)| {
        state == IntakeState::Rejected.as_str() && by.as_deref() == Some(DECIDED_BY_HOST)
    }))
}

/// 同一来源、同一链接、同一内容标记（`comment_id` 等于 `base` 或以 `base` + `separator` 开头）
/// 被宿主作废过几行；即下一行要用的代数。
pub fn voided_count(
    conn: &Connection,
    source: &str,
    link: &str,
    base: &str,
    separator: char,
) -> IssueResult<u32> {
    let prefix = format!("{base}{separator}");
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM issue_intake
         WHERE source = ?1 AND link = ?2 AND decided_by = ?3
           AND (comment_id = ?4 OR substr(comment_id, 1, length(?5)) = ?5)",
        params![source, link, DECIDED_BY_HOST, base, prefix],
        |row| row.get(0),
    )?;
    Ok(u32::try_from(count).unwrap_or(u32::MAX))
}
