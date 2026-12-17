//! 只追加的审计：授权创建与撤回、每次重校（结果 + 原因码）、越档动作、验收结论。
//! `issue_audit` 表由触发器挡住 UPDATE / DELETE。

use super::codes::IssueResult;
use super::store::new_id;
use super::tier::Tier;
use rusqlite::{params, Connection};

pub const KIND_MANDATE_CREATED: &str = "mandate_created";
pub const KIND_MANDATE_REVOKED: &str = "mandate_revoked";
pub const KIND_REVALIDATE: &str = "revalidate";
pub const KIND_ESCALATION: &str = "escalation";
pub const KIND_ESCALATION_DECIDED: &str = "escalation_decided";
pub const KIND_REVIEW: &str = "review";
/// 外部交接任务的一次性放行（Q196，见 [`super::one_shot`]）：本人批准时追加 granted（行 id 即放行 id），
/// gate 认出后追加 consumed（detail = 放行 id）。
pub const KIND_ONE_SHOT_GRANTED: &str = "one_shot_granted";
pub const KIND_ONE_SHOT_CONSUMED: &str = "one_shot_consumed";
/// 本人批准了，但被拦动作原文超长（带截断标记），不发一次性放行（Q196）。
pub const KIND_ONE_SHOT_REFUSED: &str = "one_shot_refused_truncated";

/// 同事派任务的上级关系读到一次（[`super::assigner_relation`]）：结果 allowed 即是上级；
/// detail 是 `{share_uuid, fetched_at}`。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const KIND_ASSIGNER_RELATION: &str = "assigner_relation";

pub const RESULT_ALLOWED: &str = "allowed";
pub const RESULT_DENIED: &str = "denied";
pub const REASON_OK: &str = "ok";
/// 重校不通过、但用掉一次本人批准的放行而放行时，越档审计记的原因。
pub const REASON_ONE_SHOT: &str = "one_shot";

pub struct Entry<'a> {
    pub issue_id: &'a str,
    pub kind: &'a str,
    pub mandate_id: Option<&'a str>,
    pub tier: Option<Tier>,
    pub allowed: bool,
    pub reason: &'a str,
    pub detail: &'a str,
}

pub fn record(conn: &Connection, entry: &Entry<'_>, now: i64) -> IssueResult<()> {
    record_as(conn, &new_id(), entry, now)
}

/// 同 [`record`]，行 id 由调用方给（一次性放行用它当放行 id）。
pub fn record_as(conn: &Connection, id: &str, entry: &Entry<'_>, now: i64) -> IssueResult<()> {
    conn.execute(
        "INSERT INTO issue_audit (id, at, issue_id, kind, mandate_id, tier, result, reason, detail)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            id,
            now,
            entry.issue_id,
            entry.kind,
            entry.mandate_id,
            entry.tier.map(Tier::as_str),
            if entry.allowed {
                RESULT_ALLOWED
            } else {
                RESULT_DENIED
            },
            entry.reason,
            entry.detail
        ],
    )?;
    Ok(())
}

/// 某任务的审计条数。
#[cfg(test)]
pub fn count(conn: &Connection, issue_id: &str, kind: &str) -> IssueResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM issue_audit WHERE issue_id = ?1 AND kind = ?2",
        params![issue_id, kind],
        |row| row.get(0),
    )?)
}
