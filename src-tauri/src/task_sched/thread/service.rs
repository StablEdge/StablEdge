//! 对话定时的登记、预览与列表（网关路由与 UI 命令共用）。取消 / 暂停 / 删除在
//! [`super::lifecycle`]，收件箱在 [`super::inbox`]。
//!
//! 登记的校验顺序：无人值守 → 入参（标题、prompt、去处、权限档）→ 规则 → 调用对话 → 上限；
//! 上限检查与插入在同一个 IMMEDIATE 事务里，并发登记不会超额。

use chrono::{DateTime, Utc};
use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::calendar::{jitter_ms, next_slot_after};
use super::codes;
use super::constants::{
    THREAD_SCHEDULE_MAX_PER_THREAD, THREAD_SCHEDULE_MAX_PER_USER, THREAD_SCHEDULE_PROMPT_MAX_CHARS,
    THREAD_SCHEDULE_TITLE_MAX_CHARS,
};
use super::dto::{schedule_changed, schedule_dto};
use super::events::{Applied, Changes};
use super::normalize::normalize;
use super::preview::{frequency, next_runs, summary};
use super::routes::{ScheduleCreateRequest, SchedulePreviewRequest};
use super::store::{self, ScheduleRow};
use super::types::{ScheduleError, SchedulePreview, ThreadScheduleDto};
use super::vocab::{
    CHANGE_CREATED, LIST_SCOPE_ALL, LIST_SCOPE_THREAD, PROFILES, SCHEDULE_ID_PREFIX,
    SCHEDULE_STATUS_ACTIVE, TARGETS,
};
use crate::storage::db::thread_link::thread_presence;

fn argument_invalid(message: impl Into<String>) -> ScheduleError {
    ScheduleError::new(codes::SCHEDULE_ARGUMENT_INVALID, message)
}

/// 去掉首尾空白后非空、且不超过 `max` 个 Unicode 标量。
fn bounded_text(field: &str, value: &str, max: usize) -> Result<String, ScheduleError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(argument_invalid(format!("{field} must not be empty")));
    }
    if trimmed.chars().count() > max {
        return Err(argument_invalid(format!(
            "{field} exceeds {max} characters"
        )));
    }
    Ok(trimmed.to_owned())
}

fn one_of(field: &str, value: &str, allowed: &[&str]) -> Result<(), ScheduleError> {
    if allowed.contains(&value) {
        Ok(())
    } else {
        Err(argument_invalid(format!(
            "{field} must be one of {allowed:?}"
        )))
    }
}

/// 预览：只校验与计算，不落库，也不看调用对话（确认卡出现前调用）。
pub(crate) fn preview(
    request: &SchedulePreviewRequest,
    now: DateTime<Utc>,
) -> Result<SchedulePreview, ScheduleError> {
    let normalized = normalize(&request.when, request.timezone.as_deref(), now)?;
    let anchor = now.timestamp_millis();
    let (high_frequency, runs_per_day) = frequency(&normalized.rule);
    Ok(SchedulePreview {
        next_runs: next_runs(&normalized.rule, &normalized.tz, anchor, 0, now, None),
        rule_summary: summary(&normalized.rule, &normalized.tz),
        normalized_rule: normalized.stored,
        high_frequency,
        runs_per_day,
    })
}

/// 登记（用户已在确认卡上批准）。调用对话不存在或已隐藏返回 `THREAD_SCHEDULE_TARGET_MISSING`。
pub(crate) fn create(
    conn: &Connection,
    request: &ScheduleCreateRequest,
    now: DateTime<Utc>,
) -> Result<Applied<ThreadScheduleDto>, ScheduleError> {
    if request.unattended {
        return Err(ScheduleError::new(
            codes::SCHEDULE_UNATTENDED_FORBIDDEN,
            "schedule_create is not allowed in unattended turns",
        ));
    }
    let title = bounded_text("title", &request.title, THREAD_SCHEDULE_TITLE_MAX_CHARS)?;
    let prompt = bounded_text("prompt", &request.prompt, THREAD_SCHEDULE_PROMPT_MAX_CHARS)?;
    one_of("target", &request.target, &TARGETS)?;
    one_of("permission_profile", &request.permission_profile, &PROFILES)?;
    let normalized = normalize(&request.when, request.timezone.as_deref(), now)?;
    let now_ms = now.timestamp_millis();
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let presence = thread_presence(&tx, &request.from_thread_id)?
        .filter(|presence| !presence.hidden)
        .ok_or_else(|| {
            ScheduleError::new(
                codes::THREAD_SCHEDULE_TARGET_MISSING,
                "the calling conversation no longer exists",
            )
        })?;
    if store::count_live(&tx, Some(&request.from_thread_id))? >= THREAD_SCHEDULE_MAX_PER_THREAD {
        return Err(ScheduleError::new(
            codes::SCHEDULE_LIMIT_THREAD,
            format!("this conversation already has {THREAD_SCHEDULE_MAX_PER_THREAD} schedules"),
        ));
    }
    if store::count_live(&tx, None)? >= THREAD_SCHEDULE_MAX_PER_USER {
        return Err(ScheduleError::new(
            codes::SCHEDULE_LIMIT_USER,
            format!("this account already has {THREAD_SCHEDULE_MAX_PER_USER} schedules"),
        ));
    }
    let id = format!("{SCHEDULE_ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    let jitter = jitter_ms(&id, &normalized.rule);
    let slot = next_slot_after(&normalized.rule, &normalized.tz, now_ms, now)
        .ok_or_else(|| ScheduleError::new(codes::SCHEDULE_RULE_INVALID, "the rule never fires"))?;
    let row = ScheduleRow {
        id,
        thread_id: request.from_thread_id.clone(),
        workspace_id: presence.workspace_uuid.filter(|uuid| !uuid.is_empty()),
        title,
        prompt,
        rule_kind: normalized.stored.rule_kind,
        rule_expr: normalized.stored.rule_expr,
        timezone: normalized.stored.timezone,
        target: request.target.clone(),
        permission_profile: request.permission_profile.clone(),
        status: SCHEDULE_STATUS_ACTIVE.to_owned(),
        next_due_at: Some(slot.timestamp_millis() + jitter),
        jitter_ms: jitter,
        run_count: 0,
        last_run_at: None,
        last_run_status: None,
        confirmed_at: now_ms,
        created_at: now_ms,
        updated_at: now_ms,
    };
    store::insert(&tx, &row)?;
    tx.commit()?;
    Ok(Applied {
        value: schedule_dto(&row, now),
        changes: Changes {
            schedules: vec![schedule_changed(&row, CHANGE_CREATED)],
            runs: Vec::new(),
        },
    })
}

/// UI 列表（`thread_id` 为空列出全部）。
pub(crate) fn list(
    conn: &Connection,
    thread_id: Option<&str>,
    include_inactive: bool,
    now: DateTime<Utc>,
) -> Result<Vec<ThreadScheduleDto>, ScheduleError> {
    let rows = store::list(conn, thread_id, include_inactive)?;
    Ok(rows.iter().map(|row| schedule_dto(row, now)).collect())
}

/// 网关列表：`scope = thread` 只看调用对话名下，`all` 看全部；只给 active 与 paused。
pub(crate) fn list_for_agent(
    conn: &Connection,
    from_thread_id: &str,
    scope: &str,
    now: DateTime<Utc>,
) -> Result<Vec<ThreadScheduleDto>, ScheduleError> {
    match scope {
        LIST_SCOPE_THREAD => list(conn, Some(from_thread_id), false, now),
        LIST_SCOPE_ALL => list(conn, None, false, now),
        _ => Err(argument_invalid(format!(
            "scope must be {LIST_SCOPE_THREAD} or {LIST_SCOPE_ALL}"
        ))),
    }
}

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
