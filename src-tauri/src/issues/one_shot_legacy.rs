//! 旧数据迁移（Q196）：撤回旧版本给外部交接任务补签的长期越档授权。
//!
//! Q196 之前，本人批准外部交接任务的越档动作时补签一条本人授权（`basis.path = escalation_approval`），
//! 之后同类动作一直放行。改成一次性放行后，这些授权要失效：
//!
//! 1. 外部交接任务上每条还没撤回的 `escalation_approval` 授权，追加一条撤回
//!    （[`REVOKE_ONE_SHOT_MIGRATION`]），不改原记录；
//! 2. 被撤回的若是任务当前（最近一条）授权，按原始外部授权（第一条，`intake` 路径）的发起人、强度、
//!    档位、依据与范围补签一条，任务回到交接时的档位（原档位不是 `local_edit` 也照原档位）；
//!    当前策略已不允许这个档位时只撤不补，打 warn，越档动作照常转「等我审」。
//!
//! 只追加，可重复执行：第二次跑时已经没有未撤回的 `escalation_approval` 授权，什么都不写。
//! 本人任务（非外部交接）的补签授权不动。

use super::codes::IssueResult;
use super::constants::BASIS_PATH_ESCALATION;
use super::intake::constants::BASIS_PATH_INTAKE;
use super::intake::external_accept::is_external_handoff;
use super::mandate::{self, Basis, Grant, Mandate, Policy, REVOKE_ONE_SHOT_MIGRATION};
use rusqlite::{Connection, OptionalExtension};

/// 撤回说明（写进撤回记录与审计的 reason）。
const MIGRATION_REASON: &str = "外部交接任务的越档批准改为一次性放行（Q196），撤回旧的长期授权";

/// 一条授权的准入依据；没有这条授权或依据读不出来时为 `None`。
fn basis_of(conn: &Connection, id: &str) -> IssueResult<Option<Basis>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT basis_json FROM issue_mandate WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(raw.and_then(|raw| serde_json::from_str(&raw).ok()))
}

/// 还没撤回的授权 id，按任务、创建顺序排。
fn live_mandates(conn: &Connection) -> IssueResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT m.issue_id, m.id FROM issue_mandate m
         WHERE NOT EXISTS(SELECT 1 FROM issue_mandate_revocation r WHERE r.mandate_id = m.id)
         ORDER BY m.issue_id, m.created_at, m.rowid",
    )?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// 任务的第一条授权（交接时的外部授权）。
fn first_mandate(conn: &Connection, issue_id: &str) -> IssueResult<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT id FROM issue_mandate WHERE issue_id = ?1 ORDER BY created_at, rowid LIMIT 1",
            [issue_id],
            |row| row.get(0),
        )
        .optional()?)
}

/// 按原始外部授权补签。原授权不是外部准入路径、或当前策略不允许时只打 warn。
fn regrant(conn: &Connection, issue_id: &str, policy: &Policy, now: i64) -> IssueResult<()> {
    let Some(first) = first_mandate(conn, issue_id)? else {
        return Ok(());
    };
    let original: Option<Mandate> = mandate::by_id(conn, &first)?;
    let basis = basis_of(conn, &first)?;
    let (Some(original), Some(basis)) = (original, basis) else {
        tracing::warn!(issue_id, "旧越档授权已撤回，但读不出原始外部授权，不补签");
        return Ok(());
    };
    if basis.path != BASIS_PATH_INTAKE {
        tracing::warn!(issue_id, path = %basis.path, "原始授权不是外部准入，不补签");
        return Ok(());
    }
    let tier = original.max_tier;
    if !policy.allows(tier) || tier > policy.cap_for(original.actor.kind()) {
        tracing::warn!(
            issue_id,
            tier = tier.as_str(),
            "当前策略不允许按原档位补签，只撤不补"
        );
        return Ok(());
    }
    let grant = Grant {
        actor: original.actor,
        explicit: original.explicit,
        max_tier: tier,
        basis,
        scope_note: original.scope_note,
    };
    mandate::grant(conn, issue_id, &grant, policy, now)?;
    Ok(())
}

/// 撤回外部交接任务上的旧长期越档授权并按原外部授权补签。返回被处理的任务 id。
pub fn migrate(conn: &Connection, policy: &Policy, now: i64) -> IssueResult<Vec<String>> {
    let mut touched: Vec<String> = Vec::new();
    for (issue_id, id) in live_mandates(conn)? {
        let is_escalation = basis_of(conn, &id)?.is_some_and(|b| b.path == BASIS_PATH_ESCALATION);
        if !is_escalation || !is_external_handoff(conn, &issue_id)? {
            continue;
        }
        let latest = mandate::latest(conn, &issue_id)?;
        let Some(found) = mandate::by_id(conn, &id)? else {
            continue;
        };
        mandate::revoke(
            conn,
            &found,
            REVOKE_ONE_SHOT_MIGRATION,
            MIGRATION_REASON,
            now,
        )?;
        if latest.is_some_and(|m| m.id == id) {
            regrant(conn, &issue_id, policy, now)?;
        }
        if !touched.contains(&issue_id) {
            touched.push(issue_id);
        }
    }
    Ok(touched)
}

/// 在自己的事务里跑 [`migrate`]；`service::open` 在本进程第一次打开库时调用，失败只打 warn。
pub fn run(conn: &mut Connection, policy: &Policy, now: i64) -> IssueResult<Vec<String>> {
    let tx = conn.transaction()?;
    let touched = migrate(&tx, policy, now)?;
    tx.commit()?;
    if !touched.is_empty() {
        tracing::info!(count = touched.len(), "外部交接任务的旧长期越档授权已撤回");
    }
    Ok(touched)
}

/// 测试用：任务上某种撤回的条数。
#[cfg(test)]
pub fn revocations(conn: &Connection, issue_id: &str, kind: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM issue_mandate_revocation r JOIN issue_mandate m ON m.id = r.mandate_id
         WHERE m.issue_id = ?1 AND r.kind = ?2",
        rusqlite::params![issue_id, kind],
        |row| row.get(0),
    )
    .unwrap_or_default()
}
