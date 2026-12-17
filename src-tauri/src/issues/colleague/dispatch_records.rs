//! 派出记录（待办历史 F3）：每一次把任务派给同事的结果，读时从 `issue_history` 推导，不另建表、不迁移，
//! 历史数据同样能出。用户 11-22 定：派出被拒绝或我收回时本机任务保持打开，另外列出这条记录。
//!
//! 推导规则（按时间顺序扫一条任务的相关历史）：
//! - `dispatched`，正文 `colleague:<uuid>`：开始一次派出；上一次还在途就记为 [`DispatchOutcome::Superseded`]。
//! - actor 是 `colleague:*` 的 `status` / `submitted`：远端状态回流。`approved` / `declined` 结束这一次；
//!   `cancelled` 由 `colleague:system` 写的是系统收回（离职），其余是本人收回（派出方只有自己能取消）。
//! - `reassigned` 或非同事的 `dispatched`：还在途时说明本人把任务收回或改给了别人，记为本人收回。
//! - `dispatch_failed`：UB 没建成（Q275），单独一条 [`DispatchOutcome::Failed`]。
//!
//! 映射表只在本机标 `gone` / `revoked`（不写历史），所以扫完后最后一次还在途时，再拿当前映射补上终态。
//! 显示名取映射表里出现过的（改派后旧接收人的映射被覆盖，名字可能取不到，交给前端显示「同事」）。

use super::constants::{
    status, HISTORY_ACTOR_COLLEAGUE_PREFIX, HISTORY_ACTOR_COLLEAGUE_SYSTEM,
    HISTORY_KIND_DISPATCH_FAILED, HISTORY_KIND_REASSIGNED,
};
use super::remote::system_reason_code;
use crate::issues::constants::history_kind as hk;
use serde::{Deserialize, Serialize};

#[path = "dispatch_records_query.rs"]
mod query;
pub use query::list;

/// 一次最多返回多少条派出记录（新的在前）。
pub const DISPATCH_RECORDS_MAX: usize = 500;
/// 历史正文里状态与原因之间的分隔符（与 `remote::history_text` 一致）。
const TEXT_SEPARATOR: char = '：';

/// 一次派出的结局。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum DispatchOutcome {
    /// 还在途：待接受、已接受、已交回、被打回。
    InFlight,
    /// 对方做完、验收通过。
    Approved,
    /// 对方拒绝。
    Declined,
    /// 本人收回（含收回后改给自己或 Agent）。
    Recalled,
    /// 对方离开企业，系统收回。
    SystemCancelled,
    /// 对方那边已不存在（本机推断）。
    Gone,
    /// 这条转发已被撤回。
    Revoked,
    /// 还在途时又派给了另一位同事。
    Superseded,
    /// UB 没建成，没有送到对方。
    Failed,
}

/// 一条派出记录。`anchor_history_id` 是时间线上要定位的那一条历史：结束的取结束那一条，在途或只在映射里
/// 结束的取派出那一条。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueDispatchRecord {
    pub issue_id: String,
    /// 接收人；派发失败时为空字符串。
    pub assignee_user_uuid: String,
    pub assignee_display: Option<String>,
    pub dispatched_at: i64,
    pub outcome: DispatchOutcome,
    pub ended_at: Option<i64>,
    pub reason: Option<String>,
    pub reason_code: Option<String>,
    pub anchor_history_id: String,
}

/// 推导用的一条历史。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryEvent {
    pub id: String,
    pub at: i64,
    pub actor: String,
    pub kind: String,
    pub text: String,
}

/// 推导用的当前映射（派出方那一行）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MappingHint {
    pub assignee_user_uuid: String,
    pub status: String,
    pub status_at: i64,
    pub reason: Option<String>,
    pub reason_code: Option<String>,
}

fn colleague_of(text: &str) -> Option<&str> {
    text.strip_prefix(HISTORY_ACTOR_COLLEAGUE_PREFIX)
        .map(str::trim)
        .filter(|uuid| !uuid.is_empty())
}

fn is_remote(event: &HistoryEvent) -> bool {
    (event.kind == hk::STATUS || event.kind == hk::SUBMITTED)
        && event.actor.starts_with(HISTORY_ACTOR_COLLEAGUE_PREFIX)
}

/// 像原因码的片段：小写字母开头，只含小写字母、数字、下划线。
fn looks_like_code(part: &str) -> bool {
    part.starts_with(|c: char| c.is_ascii_lowercase())
        && part
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// 远端状态正文 `status：reason_code：reason：summary` 拆成（状态，原因码，原因）；没有的部分为 `None`。
/// 原因码只在 `colleague:system` 写的条目里出现（`remote::history_actor`）：认识的码直接认，
/// 系统条目里像码的首段也当码（UB 以后加的新码）。
fn parse_status(text: &str, by_system: bool) -> (&str, Option<String>, Option<String>) {
    let mut parts = text.split(TEXT_SEPARATOR).map(str::trim);
    let head = parts.next().unwrap_or_default();
    let mut rest: Vec<&str> = parts.filter(|p| !p.is_empty()).collect();
    let code = rest
        .first()
        .filter(|first| {
            system_reason_code(Some(first)).is_some() || (by_system && looks_like_code(first))
        })
        .map(|first| (*first).to_owned());
    if code.is_some() {
        rest.remove(0);
    }
    let reason = (!rest.is_empty()).then(|| rest.join(&TEXT_SEPARATOR.to_string()));
    (head, code, reason)
}

/// 远端终态对应的结局；不是终态（在途）时为 `None`。
fn outcome_of(status_text: &str, system: bool) -> Option<DispatchOutcome> {
    match status_text {
        status::APPROVED => Some(DispatchOutcome::Approved),
        status::DECLINED => Some(DispatchOutcome::Declined),
        status::CANCELLED if system => Some(DispatchOutcome::SystemCancelled),
        status::CANCELLED => Some(DispatchOutcome::Recalled),
        status::GONE => Some(DispatchOutcome::Gone),
        status::REVOKED => Some(DispatchOutcome::Revoked),
        _ => None,
    }
}

fn close(record: &mut IssueDispatchRecord, outcome: DispatchOutcome, event: &HistoryEvent) {
    record.outcome = outcome;
    record.ended_at = Some(event.at);
    record.anchor_history_id = event.id.clone();
}

/// 一条任务的派出记录，按时间正序。`events` 须已按时间正序。
pub fn derive(
    issue_id: &str,
    events: &[HistoryEvent],
    mapping: Option<&MappingHint>,
) -> Vec<IssueDispatchRecord> {
    let mut out: Vec<IssueDispatchRecord> = Vec::new();
    let mut open: Option<usize> = None;
    for event in events {
        if event.kind == hk::DISPATCHED {
            if let Some(i) = open.take() {
                let outcome = if colleague_of(&event.text).is_some() {
                    DispatchOutcome::Superseded
                } else {
                    DispatchOutcome::Recalled
                };
                close(&mut out[i], outcome, event);
            }
            if let Some(uuid) = colleague_of(&event.text) {
                out.push(IssueDispatchRecord {
                    issue_id: issue_id.to_owned(),
                    assignee_user_uuid: uuid.to_owned(),
                    assignee_display: None,
                    dispatched_at: event.at,
                    outcome: DispatchOutcome::InFlight,
                    ended_at: None,
                    reason: None,
                    reason_code: None,
                    anchor_history_id: event.id.clone(),
                });
                open = Some(out.len() - 1);
            }
        } else if event.kind == HISTORY_KIND_REASSIGNED {
            if let Some(i) = open.take() {
                close(&mut out[i], DispatchOutcome::Recalled, event);
            }
        } else if event.kind == HISTORY_KIND_DISPATCH_FAILED {
            out.push(IssueDispatchRecord {
                issue_id: issue_id.to_owned(),
                assignee_user_uuid: String::new(),
                assignee_display: None,
                dispatched_at: event.at,
                outcome: DispatchOutcome::Failed,
                ended_at: Some(event.at),
                reason: None,
                reason_code: Some(event.text.clone()).filter(|t| !t.is_empty()),
                anchor_history_id: event.id.clone(),
            });
        } else if is_remote(event) {
            let Some(i) = open else { continue };
            let text = if event.kind == hk::SUBMITTED {
                status::SUBMITTED
            } else {
                event.text.as_str()
            };
            let by_system = event.actor == HISTORY_ACTOR_COLLEAGUE_SYSTEM;
            let (head, code, reason) = parse_status(text, by_system);
            // 系统收回看原因码：UB 没回操作人时 actor 也记 system，但那不一定是离职收回。
            if let Some(outcome) = outcome_of(head, code.is_some()) {
                let record = &mut out[i];
                close(record, outcome, event);
                record.reason = reason;
                record.reason_code = code;
                open = None;
            }
        }
    }
    if let (Some(i), Some(hint)) = (open, mapping) {
        apply_mapping(&mut out[i], hint);
    }
    out
}

/// 最后一次还在途、而当前映射（同一接收人）已到终态时补上：`gone` / `revoked` 只记在映射里。
fn apply_mapping(record: &mut IssueDispatchRecord, hint: &MappingHint) {
    if hint.assignee_user_uuid != record.assignee_user_uuid {
        return;
    }
    let system = hint
        .reason_code
        .as_deref()
        .is_some_and(|code| !code.trim().is_empty());
    if let Some(outcome) = outcome_of(&hint.status, system) {
        record.outcome = outcome;
        record.ended_at = Some(hint.status_at);
        record.reason = hint.reason.clone();
        record.reason_code = hint.reason_code.clone();
    }
}

#[cfg(test)]
#[path = "dispatch_records_tests.rs"]
mod tests;
