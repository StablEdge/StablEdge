//! 远端派任务状态回流（同步、通知、本人动作的响应都走这里）：按 `status_at` 幂等，终态之后忽略。
//!
//! 派出方（`assigner`）这一侧，任务负责人是同事时：
//! - `accepted` / `returned`：进行中（同事在做）；
//! - `submitted`：已交付，验收人是本人 → 「等我验收」；
//! - `approved`：任务结束为 completed；
//! - `declined` / `cancelled`：负责人改回本人、回到未开始，历史记原因（系统收回记 `colleague:system`）。
//!
//! 接收方（`assignee`）这一侧：`returned` 回到进行中并记打回原因；`approved` 结束为 completed；
//! `cancelled`（派出方取消或离开团队）结束为 cancelled；其余只更新映射。

use super::constants::{
    status, HISTORY_ACTOR_COLLEAGUE_PREFIX, HISTORY_ACTOR_COLLEAGUE_SYSTEM,
    REASON_CODE_ASSIGNER_LEFT, REASON_CODE_MEMBER_LEFT, ROLE_ASSIGNER,
};
use super::store::{self, iso_ms, TaskRow};
use super::transitions::is_terminal;
use crate::collab_types::task_views::ShareTaskState;
use crate::issues::codes::{IssueError, IssueResult, ISSUE_COLLEAGUE_TASK_NOT_FOUND};
use crate::issues::constants::{history_kind as hk, HISTORY_ACTOR_SELF};
use crate::issues::lifecycle;
use crate::issues::model::{Activity, AssigneeKind, IssueRecord, Outcome, Phase};
use crate::issues::rows::{self, add_history};
use rusqlite::{params, Connection};

/// 回流结果：`Applied` 带更新后的任务；`Ignored` 表示旧消息、重复或终态之后，什么都没改。
#[derive(Debug, Clone, PartialEq)]
pub enum RemoteOutcome {
    Applied(Box<IssueRecord>),
    Ignored,
}

fn stale(row: &TaskRow, next: &ShareTaskState, at: i64) -> bool {
    let current = &row.info;
    // `gone` 只是本机推断（Q278）：UB 又能取到时按 UB 写回真实状态（单条同步自愈）。它的 status_at 是
    // 本机标记的时间，不和 UB 时间比。其他终态照旧不改。
    if current.status == status::GONE {
        return next.status == status::GONE;
    }
    is_terminal(&current.status)
        || at < current.status_at
        || (at == current.status_at && next.status == current.status)
}

/// UB 系统收回的原因码（负责人 / 派出方离开企业）；不认识或为空时为 `None`。
/// 只用于分类与日志，历史的 actor 判定仍看 `reason_code` 是否为空。
pub fn system_reason_code(code: Option<&str>) -> Option<&'static str> {
    match code? {
        REASON_CODE_MEMBER_LEFT => Some(REASON_CODE_MEMBER_LEFT),
        REASON_CODE_ASSIGNER_LEFT => Some(REASON_CODE_ASSIGNER_LEFT),
        _ => None,
    }
}

fn history_actor(next: &ShareTaskState) -> String {
    match next.status_by_user_uuid.as_deref().map(str::trim) {
        Some(user) if !user.is_empty() && next.reason_code.is_none() => {
            format!("{HISTORY_ACTOR_COLLEAGUE_PREFIX}{user}")
        }
        _ => HISTORY_ACTOR_COLLEAGUE_SYSTEM.to_owned(),
    }
}

/// 历史正文：状态，有原因 / 说明时跟在后面。
fn history_text(next: &ShareTaskState) -> String {
    let extra = [
        next.reason_code.as_deref(),
        next.reason.as_deref(),
        next.submitted_summary.as_deref(),
    ]
    .into_iter()
    .flatten()
    .map(str::trim)
    .filter(|t| !t.is_empty())
    .collect::<Vec<_>>()
    .join("：");
    if extra.is_empty() {
        next.status.clone()
    } else {
        format!("{}：{extra}", next.status)
    }
}

/// 本机读详情（`GET /shares/{share_uuid}`）拿到的状态：先记上级关系（只有这条路径记；本机是接收方才记，
/// 见 [`crate::issues::assigner_relation`]），再照常写回。调用方负责事务。
pub fn apply_fetched(
    conn: &Connection,
    share_uuid: &str,
    next: &ShareTaskState,
    now: i64,
) -> IssueResult<RemoteOutcome> {
    let relation = Ok(next.assigner_relation.as_ref());
    crate::issues::assigner_relation::record_fetched(conn, share_uuid, relation, now)?;
    apply(conn, share_uuid, next, now)
}

/// 把 UB 的最新状态写回本机。调用方负责事务。
pub fn apply(
    conn: &Connection,
    share_uuid: &str,
    next: &ShareTaskState,
    now: i64,
) -> IssueResult<RemoteOutcome> {
    let Some(mut row) = store::by_share(conn, share_uuid)? else {
        return Err(IssueError::new(
            ISSUE_COLLEAGUE_TASK_NOT_FOUND,
            "本机没有这条派任务",
        ));
    };
    if next.status.is_empty()
        || (!next.request_id.is_empty() && next.request_id != row.info.request_id)
    {
        return Ok(RemoteOutcome::Ignored);
    }
    let at = iso_ms(next.status_at.as_deref(), now);
    if stale(&row, next, at) {
        return Ok(RemoteOutcome::Ignored);
    }
    if let Some(code) = system_reason_code(next.reason_code.as_deref()) {
        tracing::debug!(status = %next.status, reason_code = code, "colleague task system cancel");
    }
    row.info.status = next.status.clone();
    row.info.status_at = at;
    row.info.reason = next.reason.clone();
    row.info.reason_code = next.reason_code.clone();
    row.info.suggest_user_uuid = next.suggest_user_uuid.clone();
    if next.submitted_summary.is_some() {
        row.info.submitted_summary = next.submitted_summary.clone();
    }
    store::update_status(conn, &row, now)?;
    // 远端状态变了，本机「开始做」只对上一个状态成立（打回后要重新点开始）。
    store::clear_started(conn, &row.issue_id, now)?;
    let issue = rows::get(conn, &row.issue_id, now)?.record;
    if issue.phase == Phase::Open {
        if row.info.role == ROLE_ASSIGNER {
            if issue.assignee_kind == AssigneeKind::Colleague {
                on_assigner(conn, &issue, next, now)?;
            }
        } else {
            on_assignee(conn, &issue, next, now)?;
        }
    }
    Ok(RemoteOutcome::Applied(Box::new(
        rows::get(conn, &row.issue_id, now)?.record,
    )))
}

fn set_activity(conn: &Connection, id: &str, activity: Activity, now: i64) -> IssueResult<()> {
    conn.execute(
        "UPDATE issue SET activity = ?1, activity_at = ?2, accepted = 0, updated_at = ?2
         WHERE id = ?3",
        params![activity.as_str(), now, id],
    )?;
    Ok(())
}

fn on_assigner(
    conn: &Connection,
    issue: &IssueRecord,
    next: &ShareTaskState,
    now: i64,
) -> IssueResult<()> {
    let actor = history_actor(next);
    let text = history_text(next);
    match next.status.as_str() {
        status::ACCEPTED | status::RETURNED => {
            set_activity(conn, &issue.id, Activity::Running, now)?;
            add_history(conn, &issue.id, &actor, hk::STATUS, &text, now)
        }
        status::SUBMITTED => {
            set_activity(conn, &issue.id, Activity::Submitted, now)?;
            let summary = next.submitted_summary.as_deref().unwrap_or_default();
            add_history(conn, &issue.id, &actor, hk::SUBMITTED, summary, now)
        }
        status::APPROVED => {
            add_history(conn, &issue.id, &actor, hk::STATUS, &text, now)?;
            lifecycle::end(
                conn,
                &issue.id,
                HISTORY_ACTOR_SELF,
                Outcome::Completed,
                "",
                now,
            )
        }
        status::DECLINED | status::CANCELLED => {
            conn.execute(
                "UPDATE issue SET assignee_kind = ?1, assignee_thread_id = NULL, activity = ?2,
                     activity_at = ?3, accepted = 0, updated_at = ?3, self_started_at = NULL
                 WHERE id = ?4",
                params![
                    AssigneeKind::SelfUser.as_str(),
                    Activity::Idle.as_str(),
                    now,
                    issue.id
                ],
            )?;
            add_history(conn, &issue.id, &actor, hk::STATUS, &text, now)
        }
        _ => add_history(conn, &issue.id, &actor, hk::STATUS, &text, now),
    }
}

fn on_assignee(
    conn: &Connection,
    issue: &IssueRecord,
    next: &ShareTaskState,
    now: i64,
) -> IssueResult<()> {
    let actor = history_actor(next);
    let text = history_text(next);
    match next.status.as_str() {
        status::RETURNED => {
            conn.execute(
                "UPDATE issue SET activity = ?1, activity_at = ?2, accepted = 0, updated_at = ?2
                 WHERE id = ?3 AND assignee_kind = ?4",
                params![
                    Activity::Idle.as_str(),
                    now,
                    issue.id,
                    AssigneeKind::SelfUser.as_str()
                ],
            )?;
            let reason = next.reason.as_deref().unwrap_or_default();
            add_history(conn, &issue.id, &actor, hk::REVIEW_REJECTED, reason, now)
        }
        status::APPROVED => {
            add_history(conn, &issue.id, &actor, hk::REVIEW_ACCEPTED, "", now)?;
            lifecycle::end(conn, &issue.id, &actor, Outcome::Completed, "", now)
        }
        status::CANCELLED => {
            let reason = next.reason.as_deref().unwrap_or_default();
            lifecycle::end(conn, &issue.id, &actor, Outcome::Cancelled, reason, now)
        }
        _ => add_history(conn, &issue.id, &actor, hk::STATUS, &text, now),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_reason_codes_are_recognized() {
        assert_eq!(
            system_reason_code(Some("member_left")),
            Some(REASON_CODE_MEMBER_LEFT)
        );
        assert_eq!(
            system_reason_code(Some("assigner_left")),
            Some(REASON_CODE_ASSIGNER_LEFT)
        );
        assert_eq!(system_reason_code(Some("other")), None);
        assert_eq!(system_reason_code(Some("")), None);
        assert_eq!(system_reason_code(None), None);
    }

    /// 契约样例：与前端 `src/features/issues/colleague/cancelReason.test.tsx` 中
    /// `CONTRACT_SAMPLE_MEMBER_LEFT` 必须一致（前端按全角「：」切开替换原因码）。
    const CONTRACT_SAMPLE_MEMBER_LEFT: &str = "cancelled：member_left";

    #[test]
    fn history_text_member_left_matches_frontend_contract() {
        let next = ShareTaskState {
            status: status::CANCELLED.to_owned(),
            reason_code: Some(REASON_CODE_MEMBER_LEFT.to_owned()),
            ..ShareTaskState::default()
        };
        assert_eq!(history_text(&next), CONTRACT_SAMPLE_MEMBER_LEFT);
    }
}
