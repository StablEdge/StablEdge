//! 入参 `when` + `timezone` → 落库规则：形态校验、最小间隔、单次的「已过点」与「最远 15 年」。
//!
//! 单次上限按登记时区的墙钟算：登记时刻（截到分钟）加 [`THREAD_SCHEDULE_ONCE_MAX_AHEAD_YEARS`]
//! 个日历年（2 月 29 日加到平年钳到 2 月 28 日）；目标同样截到分钟比较，恰好 15 年可以，多一分钟不行。

use chrono::{DateTime, FixedOffset, Months, NaiveDateTime, Timelike, Utc};
use chrono_tz::Tz;

use super::calendar::next_slot_after;
use super::codes;
use super::constants::{
    MONTHS_PER_YEAR, MS_PER_MINUTE, THREAD_SCHEDULE_HOURLY_DEFAULT_EVERY_HOURS,
    THREAD_SCHEDULE_MIN_INTERVAL_MINUTES, THREAD_SCHEDULE_ONCE_MAX_AHEAD_YEARS,
};
use super::rule::{parse_hhmm, valid_hourly, valid_month_day, weekday_number, Rule};
use super::types::{NormalizedRule, ScheduleError, ScheduleWhen};
use super::tz;
use crate::task_sched::monthly::{MonthlyRule, MONTHLY_MAX_DAY};

/// `when.at` 不带偏移时接受的墙钟格式（秒会被截掉）。
const AT_NAIVE_FORMATS: [&str; 2] = ["%Y-%m-%dT%H:%M", "%Y-%m-%dT%H:%M:%S"];
/// `when.at` 带偏移、但不带秒时的格式（带秒的走 RFC 3339）。
const AT_OFFSET_FORMAT: &str = "%Y-%m-%dT%H:%M%:z";
/// UTC 简写后缀与它的等价偏移。
const UTC_SUFFIX: char = 'Z';
const UTC_OFFSET: &str = "+00:00";

/// 规范化结果：内存规则、落库三元组与解析好的时区。
#[derive(Debug, Clone)]
pub(crate) struct Normalized {
    pub rule: Rule,
    pub stored: NormalizedRule,
    pub tz: Tz,
}

fn invalid(message: impl Into<String>) -> ScheduleError {
    ScheduleError::new(codes::SCHEDULE_RULE_INVALID, message)
}

pub(crate) fn normalize(
    when: &ScheduleWhen,
    timezone: Option<&str>,
    now: DateTime<Utc>,
) -> Result<Normalized, ScheduleError> {
    let (name, tz) = tz::resolve_requested(timezone)?;
    let rule = to_rule(when, &tz, now)?;
    if rule.is_once() {
        check_once_window(&rule, &tz, now)?;
    }
    let (kind, expr) = rule.format();
    Ok(Normalized {
        stored: NormalizedRule {
            rule_kind: kind.to_owned(),
            rule_expr: expr,
            timezone: name,
        },
        rule,
        tz,
    })
}

fn to_rule(when: &ScheduleWhen, tz: &Tz, now: DateTime<Utc>) -> Result<Rule, ScheduleError> {
    Ok(match when {
        ScheduleWhen::InMinutes(minutes) => {
            if *minutes == 0 {
                return Err(ScheduleError::new(
                    codes::SCHEDULE_IN_PAST,
                    "in_minutes must be at least 1",
                ));
            }
            Rule::Instant(now.timestamp_millis() + i64::from(*minutes) * MS_PER_MINUTE)
        }
        ScheduleWhen::At(text) => Rule::At(parse_at(text, tz)?),
        ScheduleWhen::EveryMinutes(minutes) => {
            if *minutes < THREAD_SCHEDULE_MIN_INTERVAL_MINUTES {
                return Err(ScheduleError::new(
                    codes::SCHEDULE_INTERVAL_TOO_SHORT,
                    format!("every_minutes must be >= {THREAD_SCHEDULE_MIN_INTERVAL_MINUTES}"),
                ));
            }
            Rule::Interval { minutes: *minutes }
        }
        ScheduleWhen::Hourly(hourly) => {
            let every_hours = hourly
                .every_hours
                .unwrap_or(THREAD_SCHEDULE_HOURLY_DEFAULT_EVERY_HOURS);
            if !valid_hourly(every_hours, hourly.minute) {
                return Err(invalid("hourly needs every_hours 1-23 and minute 0-59"));
            }
            Rule::Hourly {
                every_hours,
                minute: hourly.minute,
            }
        }
        ScheduleWhen::Daily(time) => Rule::Daily(time_of(time)?),
        ScheduleWhen::Weekly(weekly) => {
            let mut days = Vec::with_capacity(weekly.days.len());
            for name in &weekly.days {
                days.push(weekday_number(name).ok_or_else(|| invalid(format!("bad day {name}")))?);
            }
            if days.is_empty() {
                return Err(invalid("weekly needs at least one day"));
            }
            days.sort_unstable();
            days.dedup();
            Rule::Weekly {
                days,
                time: time_of(&weekly.time)?,
            }
        }
        ScheduleWhen::Monthly(monthly) => {
            if !(1..=MONTHLY_MAX_DAY).contains(&monthly.day) {
                return Err(invalid("monthly day must be 1-31"));
            }
            let time = time_of(&monthly.time)?;
            Rule::Monthly(MonthlyRule {
                day: monthly.day,
                lead_days: 0,
                hour: time.hour(),
                minute: time.minute(),
            })
        }
        ScheduleWhen::Yearly(yearly) => {
            if !valid_month_day(yearly.month, yearly.day) {
                return Err(invalid("yearly month/day is not a calendar date"));
            }
            Rule::Yearly {
                month: yearly.month,
                day: yearly.day,
                time: time_of(&yearly.time)?,
            }
        }
    })
}

fn time_of(text: &str) -> Result<chrono::NaiveTime, ScheduleError> {
    parse_hhmm(text).ok_or_else(|| invalid(format!("time must be HH:MM, got {text}")))
}

fn to_minute(naive: NaiveDateTime) -> NaiveDateTime {
    naive
        .with_second(0)
        .and_then(|value| value.with_nanosecond(0))
        .unwrap_or(naive)
}

/// `at` 带偏移（`±HH:MM` / `Z`）时换成该时刻在 `tz` 下的墙钟；不带偏移时就是 `tz` 墙钟。
fn parse_at(text: &str, tz: &Tz) -> Result<NaiveDateTime, ScheduleError> {
    let text = text.trim();
    let with_offset = DateTime::parse_from_rfc3339(text)
        .or_else(|_| DateTime::parse_from_str(text, AT_OFFSET_FORMAT))
        .or_else(|error| match text.strip_suffix(UTC_SUFFIX) {
            Some(body) => {
                DateTime::parse_from_str(&format!("{body}{UTC_OFFSET}"), AT_OFFSET_FORMAT)
            }
            None => Err(error),
        });
    if let Ok(instant) = with_offset {
        return Ok(to_minute(local_of(instant, tz)));
    }
    AT_NAIVE_FORMATS
        .iter()
        .find_map(|format| NaiveDateTime::parse_from_str(text, format).ok())
        .map(to_minute)
        .ok_or_else(|| invalid(format!("at must be YYYY-MM-DDTHH:MM, got {text}")))
}

fn local_of(instant: DateTime<FixedOffset>, tz: &Tz) -> NaiveDateTime {
    instant.with_timezone(tz).naive_local()
}

/// 单次：已过点 → `SCHEDULE_IN_PAST`；超过登记墙钟加 15 个日历年 → `SCHEDULE_TOO_FAR`。
fn check_once_window(rule: &Rule, tz: &Tz, now: DateTime<Utc>) -> Result<(), ScheduleError> {
    let Some(at) = next_slot_after(rule, tz, 0, now) else {
        return Err(ScheduleError::new(
            codes::SCHEDULE_IN_PAST,
            "the requested time has already passed",
        ));
    };
    let target = match rule {
        Rule::At(wall) => *wall,
        _ => to_minute(at.with_timezone(tz).naive_local()),
    };
    let now_local = to_minute(now.with_timezone(tz).naive_local());
    let limit = now_local.checked_add_months(Months::new(
        THREAD_SCHEDULE_ONCE_MAX_AHEAD_YEARS * MONTHS_PER_YEAR,
    ));
    if limit.is_none_or(|limit| target > limit) {
        return Err(ScheduleError::new(
            codes::SCHEDULE_TOO_FAR,
            format!("one-off schedules can be at most {THREAD_SCHEDULE_ONCE_MAX_AHEAD_YEARS} years ahead"),
        ));
    }
    Ok(())
}

#[cfg(test)]
#[path = "normalize_tests.rs"]
mod tests;
