//! 回复来源的持久化副作用队列：先落库再发送。
//!
//! - 入队与拒绝决定在同一个事务里落库，发不出去也不会丢；
//! - 发送前认领（带租约），发完结算：成功记 sent；失败按 [`SIDE_EFFECT_BACKOFF_MS`] 退避，
//!   连续失败到 [`SIDE_EFFECT_MAX_ATTEMPTS`] 次才标为 failed 报错，等本人重试；
//! - 每一步都追加一条回执（`issue_side_effect_receipt` 只追加，永久保留）。

use super::constants::{
    SIDE_EFFECT_BACKOFF_MS, SIDE_EFFECT_CLAIM_LEASE_MS, SIDE_EFFECT_MAX_ATTEMPTS,
};
use super::dedupe_key::EffectKind;
use super::types::{IntakeSource, SideEffectReceipt, SideEffectState};
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INTAKE_NOT_FOUND, ISSUE_STATE};
use crate::issues::store::{new_id, parse_enum};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

/// 回执的结果种类。
pub mod receipt {
    pub const QUEUED: &str = "queued";
    pub const SENT: &str = "sent";
    pub const RETRY: &str = "retry_scheduled";
    pub const FAILED: &str = "failed";
    pub const MANUAL_RETRY: &str = "manual_retry";
    /// 发送通道暂时不可用（未选飞书账号、账号停用、连接器没连上）：延后，不计失败次数。
    pub const DEFERRED: &str = "deferred";
}

/// 一次发送的结算方式。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Settlement {
    Sent,
    /// 可重试的失败：按退避再发，计一次失败。
    Retry(String),
    /// 重试也没用的失败（如机器人不在群里）：直接标为 failed，等本人处理后重试。
    Fatal(String),
    /// 不是这条回复的错：保持 pending 到 `until`，不计失败次数，永远不会因此变成 failed。
    Defer {
        reason: String,
        until: i64,
    },
}

/// 认领到的一条待发副作用。`kind` 与 `issue_id` 见 [`super::writeback_schema`]。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaimedEffect {
    pub id: String,
    pub claim_id: String,
    pub intake_id: String,
    pub source: IntakeSource,
    pub target: String,
    pub body: String,
    pub kind: EffectKind,
    pub issue_id: Option<String>,
}

/// 第 n 次失败后的退避。
pub fn backoff_ms(failures: i64) -> i64 {
    let index = usize::try_from(failures.max(1) - 1).unwrap_or(usize::MAX);
    SIDE_EFFECT_BACKOFF_MS
        .get(index)
        .or_else(|| SIDE_EFFECT_BACKOFF_MS.last())
        .copied()
        .unwrap_or_default()
}

pub(super) fn add_receipt(
    conn: &Connection,
    effect_id: &str,
    outcome: &str,
    attempt: i64,
    detail: &str,
    now: i64,
) -> IssueResult<()> {
    conn.execute(
        "INSERT INTO issue_side_effect_receipt (id, effect_id, at, outcome, attempt, detail)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![new_id(), effect_id, now, outcome, attempt, detail],
    )?;
    Ok(())
}

/// 入队一条回复，返回副作用 id。调用方负责把它与业务决定放进同一个事务。
pub fn enqueue(
    conn: &Connection,
    intake_id: &str,
    source: IntakeSource,
    target: &str,
    body: &str,
    now: i64,
) -> IssueResult<String> {
    let id = new_id();
    conn.execute(
        "INSERT INTO issue_side_effect (id, intake_id, source, target, body, state,
             next_attempt_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?7)",
        params![
            id,
            intake_id,
            source.as_str(),
            target,
            body,
            SideEffectState::Pending.as_str(),
            now
        ],
    )?;
    add_receipt(conn, &id, receipt::QUEUED, 0, target, now)?;
    Ok(id)
}

/// 认领到期的副作用（含租约过期的），最多 `limit` 条。
pub fn claim_due(conn: &mut Connection, now: i64, limit: usize) -> IssueResult<Vec<ClaimedEffect>> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    type Due = (
        String,
        String,
        String,
        String,
        String,
        String,
        Option<String>,
    );
    let due: Vec<Due> = {
        let mut stmt = tx.prepare(
            "SELECT id, intake_id, source, target, body, kind, issue_id FROM issue_side_effect
             WHERE (state = ?1 AND next_attempt_at <= ?3)
                OR (state = ?2 AND claim_until <= ?3)
             ORDER BY next_attempt_at, created_at LIMIT ?4",
        )?;
        let rows = stmt.query_map(
            params![
                SideEffectState::Pending.as_str(),
                SideEffectState::Claimed.as_str(),
                now,
                i64::try_from(limit).unwrap_or(i64::MAX)
            ],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut claimed = Vec::with_capacity(due.len());
    for (id, intake_id, source, target, body, kind, issue_id) in due {
        let claim_id = new_id();
        tx.execute(
            "UPDATE issue_side_effect SET state = ?1, claim_id = ?2, claim_until = ?3,
                 updated_at = ?4 WHERE id = ?5",
            params![
                SideEffectState::Claimed.as_str(),
                claim_id,
                now + SIDE_EFFECT_CLAIM_LEASE_MS,
                now,
                id
            ],
        )?;
        claimed.push(ClaimedEffect {
            source: parse_enum(&source, 2, IntakeSource::parse)?,
            kind: parse_enum(&kind, 5, EffectKind::parse)?,
            issue_id,
            id,
            claim_id,
            intake_id,
            target,
            body,
        });
    }
    tx.commit()?;
    Ok(claimed)
}

/// 结算一次发送。认领已过期被别人接手时返回 `Ok(None)`，不改任何东西。
/// 返回结算后的状态。
pub fn settle(
    conn: &mut Connection,
    claim_id: &str,
    settlement: Settlement,
    now: i64,
) -> IssueResult<Option<SideEffectState>> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let row: Option<(String, i64, Option<String>)> = tx
        .query_row(
            "SELECT id, attempts, last_error FROM issue_side_effect
             WHERE claim_id = ?1 AND state = ?2",
            params![claim_id, SideEffectState::Claimed.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((id, attempts, last_error)) = row else {
        return Ok(None);
    };
    let attempt = attempts + 1;
    let state = match &settlement {
        Settlement::Defer { reason, until } => {
            // 未选账号可能持续很久，每轮都记一条会把只追加的回执表撑大：原因变了才记。
            if last_error.as_deref() != Some(reason.as_str()) {
                add_receipt(&tx, &id, receipt::DEFERRED, attempts, reason, now)?;
            }
            tx.execute(
                "UPDATE issue_side_effect SET state = ?1, next_attempt_at = ?2, claim_id = NULL,
                     claim_until = NULL, last_error = ?3, updated_at = ?4 WHERE id = ?5",
                params![SideEffectState::Pending.as_str(), until, reason, now, id],
            )?;
            SideEffectState::Pending
        }
        Settlement::Sent => {
            tx.execute(
                "UPDATE issue_side_effect SET state = ?1, attempts = ?2, claim_id = NULL,
                     claim_until = NULL, last_error = NULL, updated_at = ?3 WHERE id = ?4",
                params![SideEffectState::Sent.as_str(), attempt, now, id],
            )?;
            add_receipt(&tx, &id, receipt::SENT, attempt, "", now)?;
            SideEffectState::Sent
        }
        Settlement::Retry(error) | Settlement::Fatal(error) => {
            let fatal = matches!(settlement, Settlement::Fatal(_));
            let exhausted = fatal || attempt >= SIDE_EFFECT_MAX_ATTEMPTS;
            let (state, outcome) = if exhausted {
                (SideEffectState::Failed, receipt::FAILED)
            } else {
                (SideEffectState::Pending, receipt::RETRY)
            };
            tx.execute(
                "UPDATE issue_side_effect SET state = ?1, attempts = ?2, next_attempt_at = ?3,
                     claim_id = NULL, claim_until = NULL, last_error = ?4, updated_at = ?5
                 WHERE id = ?6",
                params![
                    state.as_str(),
                    attempt,
                    now + backoff_ms(attempt),
                    error,
                    now,
                    id
                ],
            )?;
            add_receipt(&tx, &id, outcome, attempt, error, now)?;
            state
        }
    };
    tx.commit()?;
    Ok(Some(state))
}

/// 本人重试一条失败的回复：从头计次，立即可发。
pub fn retry(conn: &mut Connection, effect_id: &str, now: i64) -> IssueResult<String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let row: Option<(String, String)> = tx
        .query_row(
            "SELECT state, intake_id FROM issue_side_effect WHERE id = ?1",
            [effect_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((state, intake_id)) = row else {
        return Err(IssueError::new(
            ISSUE_INTAKE_NOT_FOUND,
            format!("回复 {effect_id} 不存在"),
        ));
    };
    if state != SideEffectState::Failed.as_str() {
        return Err(IssueError::new(ISSUE_STATE, "只有发送失败的回复可以重试"));
    }
    tx.execute(
        "UPDATE issue_side_effect SET state = ?1, attempts = 0, next_attempt_at = ?2,
             updated_at = ?2 WHERE id = ?3",
        params![SideEffectState::Pending.as_str(), now, effect_id],
    )?;
    add_receipt(&tx, effect_id, receipt::MANUAL_RETRY, 0, "", now)?;
    tx.commit()?;
    Ok(intake_id)
}

/// 一条副作用的全部回执，按时间先后。
pub fn receipts(conn: &Connection, effect_id: &str) -> IssueResult<Vec<SideEffectReceipt>> {
    let mut stmt = conn.prepare(
        "SELECT id, effect_id, at, outcome, attempt, detail FROM issue_side_effect_receipt
         WHERE effect_id = ?1 ORDER BY at, rowid",
    )?;
    let rows = stmt.query_map([effect_id], |row| {
        Ok(SideEffectReceipt {
            id: row.get(0)?,
            effect_id: row.get(1)?,
            at: row.get(2)?,
            outcome: row.get(3)?,
            attempt: row.get(4)?,
            detail: row.get(5)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
