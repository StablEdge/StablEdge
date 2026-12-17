//! 行 → 对外 DTO / 事件 payload。派生字段（接下来几次、规则描述、高频提示）在这里算，前端只渲染。

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};

use super::preview::{frequency, next_runs, summary};
use super::rule::Rule;
use super::store::ScheduleRow;
use super::store_run::RunRow;
use super::types::{
    RuleSummary, ThreadScheduleChangedPayload, ThreadScheduleDto, ThreadScheduleRunChangedPayload,
    ThreadScheduleRunDto,
};
use super::tz;
use super::vocab::SCHEDULE_STATUS_ACTIVE;

/// 落库规则读不出来（库被手改）时的描述：空键，前端按「规则无法识别」兜底显示。
fn unknown_summary() -> RuleSummary {
    RuleSummary {
        key: String::new(),
        params: BTreeMap::new(),
    }
}

pub(crate) fn schedule_dto(row: &ScheduleRow, now: DateTime<Utc>) -> ThreadScheduleDto {
    let tz = tz::stored(&row.timezone);
    let rule = Rule::parse(&row.rule_kind, &row.rule_expr);
    if rule.is_none() {
        tracing::warn!(id = %row.id, "thread_schedule.rule_unreadable");
    }
    let runs = match (&rule, row.status.as_str(), row.next_due_at) {
        (Some(rule), SCHEDULE_STATUS_ACTIVE, Some(next)) => {
            let first_slot = DateTime::from_timestamp_millis(next - row.jitter_ms);
            next_runs(rule, &tz, row.created_at, row.jitter_ms, now, first_slot)
        }
        _ => Vec::new(),
    };
    let (high_frequency, runs_per_day) = rule.as_ref().map(frequency).unwrap_or((false, None));
    ThreadScheduleDto {
        id: row.id.clone(),
        thread_id: row.thread_id.clone(),
        workspace_id: row.workspace_id.clone(),
        title: row.title.clone(),
        prompt: row.prompt.clone(),
        rule_kind: row.rule_kind.clone(),
        rule_expr: row.rule_expr.clone(),
        timezone: row.timezone.clone(),
        target: row.target.clone(),
        permission_profile: row.permission_profile.clone(),
        status: row.status.clone(),
        next_due_at: row.next_due_at,
        jitter_ms: row.jitter_ms,
        run_count: row.run_count,
        last_run_at: row.last_run_at,
        last_run_status: row.last_run_status.clone(),
        confirmed_at: row.confirmed_at,
        created_at: row.created_at,
        updated_at: row.updated_at,
        next_runs: runs,
        rule_summary: rule
            .as_ref()
            .map(|rule| summary(rule, &tz))
            .unwrap_or_else(unknown_summary),
        high_frequency,
        runs_per_day,
    }
}

/// `attention_reason` 存 JSON 数组；读不出来时按空数组。
fn attention_list(raw: Option<&str>) -> Vec<String> {
    raw.and_then(|text| serde_json::from_str::<Vec<String>>(text).ok())
        .unwrap_or_default()
}

pub(crate) fn run_dto(row: &RunRow) -> ThreadScheduleRunDto {
    ThreadScheduleRunDto {
        id: row.id.clone(),
        schedule_id: row.schedule_id.clone(),
        source_thread_id: row.source_thread_id.clone(),
        exec_thread_id: row.exec_thread_id.clone(),
        title_snapshot: row.title_snapshot.clone(),
        prompt_snapshot: row.prompt_snapshot.clone(),
        target: row.target.clone(),
        permission_profile: row.permission_profile.clone(),
        due_at: row.due_at,
        started_at: row.started_at,
        finished_at: row.finished_at,
        status: row.status.clone(),
        delayed: row.delayed,
        error_code: row.error_code.clone(),
        attention_reason: attention_list(row.attention_reason.as_deref()),
        summary: row.summary.clone(),
        unread: row.unread,
    }
}

pub(crate) fn run_changed(row: &RunRow) -> ThreadScheduleRunChangedPayload {
    ThreadScheduleRunChangedPayload {
        run_id: row.id.clone(),
        schedule_id: row.schedule_id.clone(),
        source_thread_id: row.source_thread_id.clone(),
        exec_thread_id: row.exec_thread_id.clone(),
        status: row.status.clone(),
        delayed: row.delayed,
        unread: row.unread,
    }
}

pub(crate) fn schedule_changed(row: &ScheduleRow, reason: &str) -> ThreadScheduleChangedPayload {
    ThreadScheduleChangedPayload {
        thread_id: row.thread_id.clone(),
        schedule_id: row.id.clone(),
        reason: reason.to_owned(),
    }
}
