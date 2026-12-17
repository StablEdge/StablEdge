//! 回写来源（Q175-D4）在回复队列上的读写：带种类与任务入队、草稿确认、不回写、按任务查。
//!
//! 草稿（`draft`）不会被 [`super::reply_queue::claim_due`] 认领：它只认 pending / claimed，
//! 所以本人点「发送」前，回写一个字都不会发出去。发送、重试、回执与结算沿用 [`super::reply_queue`]。

use super::dedupe_key::EffectKind;
use super::reply_queue::{add_receipt, receipt};
use super::types::{IntakeSource, SideEffectState};
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INTAKE_NOT_FOUND, ISSUE_STATE};
use crate::issues::store::{new_id, parse_enum};
use rusqlite::{params, Connection, OptionalExtension, Row};

/// 回执里「草稿已建」「本人确认发送」「本人选择不回写」三种结果。
pub mod writeback_receipt {
    pub const DRAFTED: &str = "drafted";
    pub const CONFIRMED: &str = "confirmed";
    pub const SKIPPED: &str = "skipped";
}

/// 一条要入队的副作用。
pub struct NewEffect<'a> {
    pub intake_id: &'a str,
    pub issue_id: Option<&'a str>,
    pub kind: EffectKind,
    pub source: IntakeSource,
    pub target: &'a str,
    pub body: &'a str,
    /// `Draft`（完成回写，等本人确认）或 `Pending`（接入回执，直接排队）。
    pub state: SideEffectState,
}

/// 队列里的一行（给命令层与测试看）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EffectRow {
    pub id: String,
    pub intake_id: String,
    pub issue_id: Option<String>,
    pub kind: EffectKind,
    pub source: IntakeSource,
    pub target: String,
    pub body: String,
    pub state: SideEffectState,
    pub attempts: i64,
    pub last_error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

const SELECT: &str = "SELECT id, intake_id, issue_id, kind, source, target, body, state,
        attempts, last_error, created_at, updated_at FROM issue_side_effect";

fn map_row(row: &Row<'_>) -> rusqlite::Result<EffectRow> {
    Ok(EffectRow {
        id: row.get(0)?,
        intake_id: row.get(1)?,
        issue_id: row.get(2)?,
        kind: parse_enum(&row.get::<_, String>(3)?, 3, EffectKind::parse)?,
        source: parse_enum(&row.get::<_, String>(4)?, 4, IntakeSource::parse)?,
        target: row.get(5)?,
        body: row.get(6)?,
        state: parse_enum(&row.get::<_, String>(7)?, 7, SideEffectState::parse)?,
        attempts: row.get(8)?,
        last_error: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

/// 入队，返回副作用 id。调用方负责把它与业务变更放进同一个事务。
pub fn enqueue_kind(conn: &Connection, effect: &NewEffect<'_>, now: i64) -> IssueResult<String> {
    let id = new_id();
    conn.execute(
        "INSERT INTO issue_side_effect (id, intake_id, issue_id, kind, source, target, body,
             state, next_attempt_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?9)",
        params![
            id,
            effect.intake_id,
            effect.issue_id,
            effect.kind.as_str(),
            effect.source.as_str(),
            effect.target,
            effect.body,
            effect.state.as_str(),
            now
        ],
    )?;
    let outcome = if effect.state == SideEffectState::Draft {
        writeback_receipt::DRAFTED
    } else {
        receipt::QUEUED
    };
    add_receipt(conn, &id, outcome, 0, effect.target, now)?;
    Ok(id)
}

pub fn find(conn: &Connection, effect_id: &str) -> IssueResult<Option<EffectRow>> {
    Ok(conn
        .query_row(&format!("{SELECT} WHERE id = ?1"), [effect_id], map_row)
        .optional()?)
}

pub fn get(conn: &Connection, effect_id: &str) -> IssueResult<EffectRow> {
    find(conn, effect_id)?
        .ok_or_else(|| IssueError::new(ISSUE_INTAKE_NOT_FOUND, format!("回复 {effect_id} 不存在")))
}

/// 某个任务最近的一条某种副作用。
pub fn latest_for_issue(
    conn: &Connection,
    issue_id: &str,
    kind: EffectKind,
) -> IssueResult<Option<EffectRow>> {
    Ok(conn
        .query_row(
            &format!(
                "{SELECT} WHERE issue_id = ?1 AND kind = ?2
                 ORDER BY created_at DESC, rowid DESC LIMIT 1"
            ),
            params![issue_id, kind.as_str()],
            map_row,
        )
        .optional()?)
}

/// 本人确认发送草稿：换上本人改过的正文，转 pending，立即可发。只有草稿可以确认。
pub fn confirm(conn: &Connection, effect_id: &str, body: &str, now: i64) -> IssueResult<()> {
    let row = get(conn, effect_id)?;
    if row.state != SideEffectState::Draft {
        return Err(IssueError::new(
            ISSUE_STATE,
            "只有还没发送的回写可以确认发送",
        ));
    }
    conn.execute(
        "UPDATE issue_side_effect SET body = ?1, state = ?2, attempts = 0, next_attempt_at = ?3,
             last_error = NULL, updated_at = ?3 WHERE id = ?4 AND state = ?5",
        params![
            body,
            SideEffectState::Pending.as_str(),
            now,
            effect_id,
            SideEffectState::Draft.as_str()
        ],
    )?;
    add_receipt(conn, effect_id, writeback_receipt::CONFIRMED, 0, "", now)
}

/// 本人选择不回写：草稿或发送失败的回写转 skipped，之后不会再发。
pub fn skip(conn: &Connection, effect_id: &str, now: i64) -> IssueResult<EffectRow> {
    let row = get(conn, effect_id)?;
    if !matches!(row.state, SideEffectState::Draft | SideEffectState::Failed) {
        return Err(IssueError::new(ISSUE_STATE, "这条回写已经在发送或已发出"));
    }
    conn.execute(
        "UPDATE issue_side_effect SET state = ?1, claim_id = NULL, claim_until = NULL,
             updated_at = ?2 WHERE id = ?3",
        params![SideEffectState::Skipped.as_str(), now, effect_id],
    )?;
    add_receipt(
        conn,
        effect_id,
        writeback_receipt::SKIPPED,
        row.attempts,
        "",
        now,
    )?;
    Ok(row)
}
