//! 第二层：模型研判。宿主只负责排队、加锁、校验结论；调模型在 sidecar
//! （`/api/v1/agent/issue-intake/judge`），外部文本在那边用分隔块包起来、明确当数据。
//!
//! 校验（不信任模型输出）：
//! - 每条启用的规则恰好判一次：缺、重复都算研判失败；
//! - 建议接入必须每条规则都通过，且每条都附上真的出现在外部文本里的原文摘录，否则降为「无建议」；
//! - 模型输出里没有档位、强度字段，外部文本要求提权也无从生效；
//! - 建议类型只认 `IssueType` 的五个值，其他值或缺失一律存空，不算研判失败。

use super::constants::{
    DEFERRABLE_JUDGE_CODES, EVIDENCE_MAX_CHARS, EVIDENCE_MAX_ITEMS, JUDGE_ERROR_DETAIL_MAX_CHARS,
    JUDGE_LEASE_MS, JUDGE_MAX_DEFERRALS, RULES, SCOPE_MAX_CHARS,
};
use super::judge_client::JudgeError;
use super::store::{self, event_kind};
use super::trigger_id::thread_key;
use super::types::{IntakeEvidence, IntakeRuleVerdict, IntakeState, IntakeSuggestion, JudgeState};
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INVALID_INPUT};
use crate::issues::constants::TITLE_MAX_CHARS;
use crate::issues::model::IssueType;
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Deserialize;

pub use super::judge_request::{judge_text, request_for, JudgeRequest};

/// sidecar 回来的一条规则结论。
#[derive(Debug, Clone, Deserialize)]
pub struct RawVerdict {
    pub rule: String,
    pub pass: bool,
    #[serde(default)]
    pub evidence: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RawJudgement {
    pub verdicts: Vec<RawVerdict>,
    pub suggestion: String,
    #[serde(default)]
    pub suggested_title: Option<String>,
    #[serde(default)]
    pub suggested_scope: Option<String>,
    #[serde(default)]
    pub suggested_type: Option<String>,
}

/// 校验后的研判结论。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Judgement {
    pub suggestion: IntakeSuggestion,
    pub rules: Vec<IntakeRuleVerdict>,
    pub evidence: Vec<IntakeEvidence>,
    pub suggested_title: Option<String>,
    pub suggested_scope: Option<String>,
    pub suggested_type: Option<IssueType>,
}

fn squash(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clip(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

/// 校验模型结论。返回 `Err` 表示结论不成形（规则缺失或重复），按研判失败处理。
pub fn validate(raw: &RawJudgement, text: &str) -> Result<Judgement, String> {
    let haystack = squash(text);
    let mut rules = Vec::with_capacity(RULES.len());
    let mut evidence = Vec::new();
    let mut all_pass_with_evidence = true;
    for (id, _) in RULES {
        let mut matches = raw.verdicts.iter().filter(|v| v.rule == *id);
        let (Some(verdict), None) = (matches.next(), matches.next()) else {
            return Err(format!("规则 {id} 没有恰好判一次"));
        };
        let quotes: Vec<String> = verdict
            .evidence
            .iter()
            .map(|q| clip(q, EVIDENCE_MAX_CHARS))
            .filter(|q| !q.is_empty() && haystack.contains(&squash(q)))
            .take(EVIDENCE_MAX_ITEMS)
            .collect();
        if !verdict.pass || quotes.is_empty() {
            all_pass_with_evidence = false;
        }
        evidence.extend(quotes.into_iter().map(|quote| IntakeEvidence {
            rule: (*id).to_owned(),
            quote,
        }));
        rules.push(IntakeRuleVerdict {
            rule: (*id).to_owned(),
            pass: verdict.pass,
        });
    }
    let suggestion = match IntakeSuggestion::parse(raw.suggestion.trim()) {
        Some(IntakeSuggestion::Accept) if all_pass_with_evidence => IntakeSuggestion::Accept,
        Some(IntakeSuggestion::Accept) | None => IntakeSuggestion::Unknown,
        Some(other) => other,
    };
    let optional = |value: &Option<String>, max: usize| {
        value
            .as_deref()
            .map(|v| clip(v, max))
            .filter(|v| !v.is_empty())
    };
    Ok(Judgement {
        suggestion,
        rules,
        evidence,
        suggested_title: optional(&raw.suggested_title, TITLE_MAX_CHARS),
        suggested_scope: optional(&raw.suggested_scope, SCOPE_MAX_CHARS),
        suggested_type: raw
            .suggested_type
            .as_deref()
            .and_then(|v| IssueType::parse(v.trim())),
    })
}

/// 取一批待研判的记录并给它们的外部线程加锁；同一线程已有未过期的锁就跳过。
pub fn claim(conn: &mut Connection, now: i64, limit: usize) -> IssueResult<Vec<String>> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let candidates: Vec<(String, String, String)> = {
        let mut stmt = tx.prepare(
            "SELECT id, source, external_thread_id FROM issue_intake
             WHERE judge_state = ?1 AND state = ?2 ORDER BY created_at, rowid",
        )?;
        let rows = stmt.query_map(
            [JudgeState::Pending.as_str(), IntakeState::Pending.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut claimed = Vec::new();
    for (id, source, thread) in candidates {
        if claimed.len() >= limit {
            break;
        }
        let key = thread_key(&source, &thread);
        let taken = tx.execute(
            "INSERT INTO issue_intake_judging (thread_key, intake_id, lease_until)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(thread_key) DO UPDATE SET intake_id = excluded.intake_id,
                 lease_until = excluded.lease_until
             WHERE issue_intake_judging.lease_until <= ?4",
            params![key, id, now + JUDGE_LEASE_MS, now],
        )?;
        if taken > 0 {
            claimed.push(id);
        }
    }
    tx.commit()?;
    Ok(claimed)
}

/// 研判失败事件（`judge_failed` / `judge_deferred`）的 detail：只有码与截断后的文本。
pub fn error_detail(error: &JudgeError) -> String {
    serde_json::json!({
        "code": error.code,
        "message": clip(&error.message, JUDGE_ERROR_DETAIL_MAX_CHARS),
    })
    .to_string()
}

/// 这次失败能否只延后（保持排队，下个租约后重试）：sidecar 标了可重试，或是配置类码
/// （没有模型、凭据租约失败）；且自上次「重新研判」起延后次数还没到上限。
pub fn should_defer(conn: &Connection, intake_id: &str, error: &JudgeError) -> IssueResult<bool> {
    let configurable = error
        .code
        .as_deref()
        .is_some_and(|code| DEFERRABLE_JUDGE_CODES.contains(&code));
    if !error.retryable && !configurable {
        return Ok(false);
    }
    Ok(deferrals_since_retry(conn, intake_id)? < JUDGE_MAX_DEFERRALS)
}

/// 自最近一次 `judge_retry`（没有就从头）以来的 `judge_deferred` 次数。按事件 rowid 排先后，
/// 同一毫秒内的事件也分得清；不加列。
pub fn deferrals_since_retry(conn: &Connection, intake_id: &str) -> IssueResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM issue_intake_event
         WHERE intake_id = ?1 AND kind = ?2 AND rowid > COALESCE(
             (SELECT MAX(rowid) FROM issue_intake_event WHERE intake_id = ?1 AND kind = ?3), 0)",
        params![
            intake_id,
            event_kind::JUDGE_DEFERRED,
            event_kind::JUDGE_RETRY
        ],
        |row| row.get(0),
    )?)
}

/// 本人点「重新研判」：只对待处理且研判失败的记录生效，改回排队并记 `judge_retry`
/// （延后计数从这里重新算）。
pub fn retry(conn: &mut Connection, intake_id: &str, now: i64) -> IssueResult<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let row = store::get(&tx, intake_id)?;
    if row.item.state != IntakeState::Pending || row.item.judge_state != JudgeState::Failed {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            "只有待处理且研判失败的记录可以重新研判",
        ));
    }
    tx.execute(
        "UPDATE issue_intake SET judge_state = ?1, updated_at = ?2 WHERE id = ?3",
        params![JudgeState::Pending.as_str(), now, intake_id],
    )?;
    store::add_event(&tx, intake_id, event_kind::JUDGE_RETRY, "", now)?;
    tx.commit()?;
    Ok(())
}

/// 放掉这条记录持有的线程锁（只放自己的）。
pub fn release(conn: &Connection, intake_id: &str) -> IssueResult<()> {
    conn.execute(
        "DELETE FROM issue_intake_judging WHERE intake_id = ?1",
        [intake_id],
    )?;
    Ok(())
}
