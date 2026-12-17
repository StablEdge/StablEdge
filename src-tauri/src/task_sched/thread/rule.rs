//! 落库规则（`rule_kind` + `rule_expr`）与内存形态 [`Rule`] 的互转。只认 [`super::vocab`]
//! 列出的前缀；任务中心 `monthly:` 前缀复用 [`crate::task_sched::monthly::parse_monthly`]。

use chrono::{NaiveDateTime, NaiveTime, Timelike};

use super::constants::{
    HOURS_PER_DAY, MONTHS_PER_YEAR, THREAD_SCHEDULE_HOURLY_MAX_EVERY_HOURS,
    THREAD_SCHEDULE_HOURLY_MIN_EVERY_HOURS, THREAD_SCHEDULE_MIN_INTERVAL_MINUTES,
};
use super::vocab::{
    AT_WALL_CLOCK_FORMAT, EXPR_FIELD_SEPARATOR, EXPR_LIST_SEPARATOR, EXPR_MONTH_DAY_SEPARATOR,
    EXPR_PREFIX_AT, EXPR_PREFIX_HOURLY, EXPR_PREFIX_INSTANT, EXPR_PREFIX_WEEKLY,
    EXPR_PREFIX_YEARLY, EXPR_TIME_SEPARATOR, RULE_KIND_DAILY, RULE_KIND_INTERVAL, RULE_KIND_ONCE,
    WEEKDAY_NAMES,
};
use crate::task_sched::monthly::{parse_monthly, MonthlyRule, MONTHLY_EXPR_PREFIX};

const MINUTES_PER_HOUR: u32 = 60;
const DAYS_PER_WEEK: u32 = 7;
/// 每月最大天数（yearly 的日校验按 2028 这个闰年取当月天数，2 月 29 日合法）。
const LEAP_REFERENCE_YEAR: i32 = 2028;

/// 一条定时规则。`weekly.days` 为去重升序的 ISO 星期号（1 = 周一）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Rule {
    Instant(i64),
    At(NaiveDateTime),
    Interval {
        minutes: u32,
    },
    Hourly {
        every_hours: u32,
        minute: u32,
    },
    Daily(NaiveTime),
    Weekly {
        days: Vec<u32>,
        time: NaiveTime,
    },
    Monthly(MonthlyRule),
    Yearly {
        month: u32,
        day: u32,
        time: NaiveTime,
    },
}

impl Rule {
    pub(crate) fn is_once(&self) -> bool {
        matches!(self, Rule::Instant(_) | Rule::At(_))
    }

    /// 解析落库值；任何一段非法返回 `None`（调用方按规则损坏处理）。
    pub(crate) fn parse(kind: &str, expr: &str) -> Option<Rule> {
        let expr = expr.trim();
        match kind {
            RULE_KIND_ONCE => {
                if let Some(ms) = expr.strip_prefix(EXPR_PREFIX_INSTANT) {
                    return ms.parse::<i64>().ok().map(Rule::Instant);
                }
                let wall = expr.strip_prefix(EXPR_PREFIX_AT)?;
                NaiveDateTime::parse_from_str(wall, AT_WALL_CLOCK_FORMAT)
                    .ok()
                    .map(Rule::At)
            }
            RULE_KIND_INTERVAL => expr
                .parse::<u32>()
                .ok()
                .filter(|minutes| *minutes >= THREAD_SCHEDULE_MIN_INTERVAL_MINUTES)
                .map(|minutes| Rule::Interval { minutes }),
            RULE_KIND_DAILY => parse_calendar(expr),
            _ => None,
        }
    }

    /// 落库形态 `(rule_kind, rule_expr)`；与 [`Rule::parse`] 互逆。
    pub(crate) fn format(&self) -> (&'static str, String) {
        match self {
            Rule::Instant(ms) => (RULE_KIND_ONCE, format!("{EXPR_PREFIX_INSTANT}{ms}")),
            Rule::At(wall) => (
                RULE_KIND_ONCE,
                format!("{EXPR_PREFIX_AT}{}", wall.format(AT_WALL_CLOCK_FORMAT)),
            ),
            Rule::Interval { minutes } => (RULE_KIND_INTERVAL, minutes.to_string()),
            Rule::Hourly {
                every_hours,
                minute,
            } => (
                RULE_KIND_DAILY,
                format!("{EXPR_PREFIX_HOURLY}{every_hours}{EXPR_FIELD_SEPARATOR}{minute:02}"),
            ),
            Rule::Daily(time) => (RULE_KIND_DAILY, hhmm(*time)),
            Rule::Weekly { days, time } => {
                let list: Vec<String> = days.iter().map(u32::to_string).collect();
                let joined = list.join(&EXPR_LIST_SEPARATOR.to_string());
                (
                    RULE_KIND_DAILY,
                    format!(
                        "{EXPR_PREFIX_WEEKLY}{joined}{EXPR_FIELD_SEPARATOR}{}",
                        hhmm(*time)
                    ),
                )
            }
            Rule::Monthly(rule) => (
                RULE_KIND_DAILY,
                format!(
                    "{MONTHLY_EXPR_PREFIX}{}{sep}{}{sep}{:02}{EXPR_TIME_SEPARATOR}{:02}",
                    rule.day,
                    rule.lead_days,
                    rule.hour,
                    rule.minute,
                    sep = EXPR_FIELD_SEPARATOR
                ),
            ),
            Rule::Yearly { month, day, time } => (
                RULE_KIND_DAILY,
                format!(
                    "{EXPR_PREFIX_YEARLY}{month:02}{EXPR_MONTH_DAY_SEPARATOR}{day:02}\
                     {EXPR_FIELD_SEPARATOR}{}",
                    hhmm(*time)
                ),
            ),
        }
    }
}

/// `HH:MM`（两位补零）。
pub(crate) fn hhmm(time: NaiveTime) -> String {
    format!(
        "{:02}{EXPR_TIME_SEPARATOR}{:02}",
        time.hour(),
        time.minute()
    )
}

/// 解析 `HH:MM`（时 0～23、分 0～59，各 1～2 位数字）。
pub(crate) fn parse_hhmm(text: &str) -> Option<NaiveTime> {
    let (h, m) = text.trim().split_once(EXPR_TIME_SEPARATOR)?;
    let hour = parse_small(h)?;
    let minute = parse_small(m)?;
    if hour >= HOURS_PER_DAY || minute >= MINUTES_PER_HOUR {
        return None;
    }
    NaiveTime::from_hms_opt(hour, minute, 0)
}

/// 1～2 位十进制数字（拒绝符号、空白与更长的串）。
fn parse_small(text: &str) -> Option<u32> {
    let ok = (1..=2).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit());
    ok.then(|| text.parse::<u32>().ok()).flatten()
}

/// `hourly` 的取值是否合法（`every_hours` 1～23，`minute` 0～59）。
pub(crate) fn valid_hourly(every_hours: u32, minute: u32) -> bool {
    (THREAD_SCHEDULE_HOURLY_MIN_EVERY_HOURS..=THREAD_SCHEDULE_HOURLY_MAX_EVERY_HOURS)
        .contains(&every_hours)
        && minute < MINUTES_PER_HOUR
}

/// `yearly` 的月日是否合法：按闰年口径取当月天数（2 月 29 日合法，平年触发时钳到 28 日）。
pub(crate) fn valid_month_day(month: u32, day: u32) -> bool {
    (1..=MONTHS_PER_YEAR).contains(&month)
        && day >= 1
        && chrono::NaiveDate::from_ymd_opt(LEAP_REFERENCE_YEAR, month, day).is_some()
}

/// ISO 星期名（`mon`～`sun`，不分大小写）→ 1～7。
pub(crate) fn weekday_number(name: &str) -> Option<u32> {
    let lower = name.trim().to_ascii_lowercase();
    WEEKDAY_NAMES
        .iter()
        .position(|candidate| *candidate == lower)
        .and_then(|index| u32::try_from(index + 1).ok())
}

fn parse_calendar(expr: &str) -> Option<Rule> {
    if expr.starts_with(MONTHLY_EXPR_PREFIX) {
        return parse_monthly(expr).map(Rule::Monthly);
    }
    if let Some(body) = expr.strip_prefix(EXPR_PREFIX_HOURLY) {
        let (every, minute) = body.split_once(EXPR_FIELD_SEPARATOR)?;
        let every_hours = parse_small(every)?;
        let minute = parse_small(minute)?;
        return valid_hourly(every_hours, minute).then_some(Rule::Hourly {
            every_hours,
            minute,
        });
    }
    if let Some(body) = expr.strip_prefix(EXPR_PREFIX_WEEKLY) {
        let (list, time) = body.split_once(EXPR_FIELD_SEPARATOR)?;
        let mut days = Vec::new();
        for item in list.split(EXPR_LIST_SEPARATOR) {
            let day = parse_small(item).filter(|d| (1..=DAYS_PER_WEEK).contains(d))?;
            days.push(day);
        }
        days.sort_unstable();
        days.dedup();
        return Some(Rule::Weekly {
            days,
            time: parse_hhmm(time)?,
        });
    }
    if let Some(body) = expr.strip_prefix(EXPR_PREFIX_YEARLY) {
        let (date, time) = body.split_once(EXPR_FIELD_SEPARATOR)?;
        let (month, day) = date.split_once(EXPR_MONTH_DAY_SEPARATOR)?;
        let (month, day) = (parse_small(month)?, parse_small(day)?);
        return valid_month_day(month, day).then_some(Rule::Yearly {
            month,
            day,
            time: parse_hhmm(time)?,
        });
    }
    parse_hhmm(expr).map(Rule::Daily)
}

#[cfg(test)]
#[path = "rule_tests.rs"]
mod tests;
