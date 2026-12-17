//! 展示用的派生字段：接下来几次（带本地日期分量与「N 年后」）、规则描述（i18n 键 + 参数）、
//! 高频提示与每天次数。preview 与 Dto 共用，前端只渲染不计算。

use std::collections::BTreeMap;

use chrono::{DateTime, Datelike, Months, NaiveDateTime, NaiveTime, TimeZone, Timelike, Utc};

use super::calendar::next_slot_after;
use super::constants::{
    HOURS_PER_DAY, MINUTES_PER_DAY, MONTHS_PER_YEAR, THREAD_SCHEDULE_HIGH_FREQUENCY_WARN_MINUTES,
    THREAD_SCHEDULE_NEXT_RUNS_COUNT, THREAD_SCHEDULE_YEARS_HINT_MIN_YEARS,
};
use super::rule::{hhmm, Rule};
use super::types::{RuleSummary, ScheduleNextRun};
use super::tz::wall_clock_to_utc;
use super::vocab::{
    EXPR_LIST_SEPARATOR, SUMMARY_DAILY, SUMMARY_HOURLY, SUMMARY_INTERVAL, SUMMARY_MONTHLY,
    SUMMARY_ONCE, SUMMARY_PARAM_AT_MS, SUMMARY_PARAM_DAY, SUMMARY_PARAM_DAYS, SUMMARY_PARAM_HOURS,
    SUMMARY_PARAM_MINUTE, SUMMARY_PARAM_MINUTES, SUMMARY_PARAM_MONTH, SUMMARY_PARAM_TIME,
    SUMMARY_WEEKLY, SUMMARY_YEARLY,
};

/// 接下来最多 [`THREAD_SCHEDULE_NEXT_RUNS_COUNT`] 次。`first_slot` 给定时从它起（Dto：落库的
/// `next_due_at - jitter_ms`），否则从 `now` 之后的第一个槽位起（preview）。`at_ms` 含 jitter；
/// 日期分量取未加 jitter 的槽位墙钟，确认卡显示的就是用户说的时刻。
pub(crate) fn next_runs<Z: TimeZone>(
    rule: &Rule,
    tz: &Z,
    anchor_ms: i64,
    jitter_ms: i64,
    now: DateTime<Utc>,
    first_slot: Option<DateTime<Utc>>,
) -> Vec<ScheduleNextRun> {
    let now_local = now.with_timezone(tz).naive_local();
    let mut runs = Vec::with_capacity(THREAD_SCHEDULE_NEXT_RUNS_COUNT);
    let mut slot = first_slot.or_else(|| next_slot_after(rule, tz, anchor_ms, now));
    while let Some(current) = slot {
        if runs.len() >= THREAD_SCHEDULE_NEXT_RUNS_COUNT {
            break;
        }
        let local = current.with_timezone(tz).naive_local();
        let years = years_between(now_local, local);
        runs.push(ScheduleNextRun {
            at_ms: current.timestamp_millis() + jitter_ms,
            year: local.year(),
            month: local.month(),
            day: local.day(),
            weekday: local.weekday().number_from_monday(),
            hour: local.hour(),
            minute: local.minute(),
            years_from_now: years,
            show_years_from_now: years >= THREAD_SCHEDULE_YEARS_HINT_MIN_YEARS,
        });
        slot = next_slot_after(rule, tz, anchor_ms, current);
    }
    runs
}

/// 两个墙钟之间的整日历年数（不足一年为 0）。
pub(crate) fn years_between(from: NaiveDateTime, to: NaiveDateTime) -> u32 {
    let mut years = u32::try_from(to.year() - from.year()).unwrap_or_default();
    while years > 0 {
        let shifted = from.checked_add_months(Months::new(years * MONTHS_PER_YEAR));
        if shifted.is_some_and(|shifted| shifted <= to) {
            break;
        }
        years -= 1;
    }
    years
}

/// 规则描述：i18n 键 + 参数（单次的 `at_ms` 为 UTC 毫秒，前端按本地时区渲染）。
pub(crate) fn summary<Z: TimeZone>(rule: &Rule, tz: &Z) -> RuleSummary {
    let mut params = BTreeMap::new();
    let mut put = |key: &str, value: String| {
        params.insert(key.to_owned(), value);
    };
    let key = match rule {
        Rule::Instant(ms) => {
            put(SUMMARY_PARAM_AT_MS, ms.to_string());
            SUMMARY_ONCE
        }
        Rule::At(wall) => {
            if let Some(at) = wall_clock_to_utc(tz, *wall) {
                put(SUMMARY_PARAM_AT_MS, at.timestamp_millis().to_string());
            }
            SUMMARY_ONCE
        }
        Rule::Interval { minutes } => {
            put(SUMMARY_PARAM_MINUTES, minutes.to_string());
            SUMMARY_INTERVAL
        }
        Rule::Hourly {
            every_hours,
            minute,
        } => {
            put(SUMMARY_PARAM_HOURS, every_hours.to_string());
            put(SUMMARY_PARAM_MINUTE, minute.to_string());
            SUMMARY_HOURLY
        }
        Rule::Daily(time) => {
            put(SUMMARY_PARAM_TIME, hhmm(*time));
            SUMMARY_DAILY
        }
        Rule::Weekly { days, time } => {
            let list: Vec<String> = days.iter().map(u32::to_string).collect();
            put(
                SUMMARY_PARAM_DAYS,
                list.join(&EXPR_LIST_SEPARATOR.to_string()),
            );
            put(SUMMARY_PARAM_TIME, hhmm(*time));
            SUMMARY_WEEKLY
        }
        Rule::Monthly(monthly) => {
            put(SUMMARY_PARAM_DAY, monthly.day.to_string());
            let time = NaiveTime::from_hms_opt(monthly.hour, monthly.minute, 0);
            put(SUMMARY_PARAM_TIME, time.map(hhmm).unwrap_or_default());
            SUMMARY_MONTHLY
        }
        Rule::Yearly { month, day, time } => {
            put(SUMMARY_PARAM_MONTH, month.to_string());
            put(SUMMARY_PARAM_DAY, day.to_string());
            put(SUMMARY_PARAM_TIME, hhmm(*time));
            SUMMARY_YEARLY
        }
    };
    RuleSummary {
        key: key.to_owned(),
        params,
    }
}

/// `(high_frequency, runs_per_day)`：只对 interval / hourly 给出每天次数（向下取整）；
/// 间隔小于 [`THREAD_SCHEDULE_HIGH_FREQUENCY_WARN_MINUTES`] 分钟即高频。
pub(crate) fn frequency(rule: &Rule) -> (bool, Option<u32>) {
    match rule {
        Rule::Interval { minutes } => (
            *minutes < THREAD_SCHEDULE_HIGH_FREQUENCY_WARN_MINUTES,
            Some(MINUTES_PER_DAY / (*minutes).max(1)),
        ),
        // 每天从 00:MM 起每 N 小时一次：0、N、2N … < 24，共 ⌊23 / N⌋ + 1 次；最短间隔一小时，不算高频。
        Rule::Hourly { every_hours, .. } => {
            let every = (*every_hours).max(1);
            (false, Some((HOURS_PER_DAY - 1) / every + 1))
        }
        _ => (false, None),
    }
}

#[cfg(test)]
#[path = "preview_tests.rs"]
mod tests;
