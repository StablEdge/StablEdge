//! 对话定时的触发时刻计算（纯函数）：给定规则、时区与锚点，求严格晚于 `after` 的下一个槽位，
//! 以及按 schedule_id 固定的 jitter。
//!
//! 与任务中心 `task_sched::due` 分开实现：这里的夏令时规则是空洞顺延、重叠取较早（见
//! [`super::tz::wall_clock_to_utc`]），任务中心是空洞跳过当天，不改它以免影响已有任务。
//! 日历规则先在本地墙钟里按升序列出候选，再逐个换成 UTC 取第一个晚于 `after` 的；墙钟换 UTC
//! 在这两条规则下单调不减，所以第一个满足的就是最早的。

use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveDateTime, TimeZone, Utc};
use sha2::{Digest, Sha256};

use super::constants::{
    CALENDAR_SEARCH_DAYS, CALENDAR_SEARCH_MONTHS, MONTHS_PER_YEAR, MS_PER_DAY, MS_PER_HOUR,
    MS_PER_MINUTE, MS_PER_SECOND, THREAD_SCHEDULE_JITTER_MAX_SECONDS,
    THREAD_SCHEDULE_JITTER_PERIOD_DIVISOR,
};
use super::rule::Rule;
use super::tz::wall_clock_to_utc;
use super::{hourly, yearly};
use crate::task_sched::monthly::MonthlyRule;

/// jitter 取 SHA-256 摘要的前这么多字节。
const JITTER_DIGEST_BYTES: usize = 8;

/// 严格晚于 `after` 的下一个槽位（不含 jitter）。`anchor_ms` 是 interval 的起算点（登记时刻）。
/// 单次规则已过点、或规则在搜索范围内没有下一次时返回 `None`。
pub(crate) fn next_slot_after<Z: TimeZone>(
    rule: &Rule,
    tz: &Z,
    anchor_ms: i64,
    after: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    let start = search_start(tz, after);
    match rule {
        Rule::Instant(ms) => DateTime::from_timestamp_millis(*ms).filter(|at| *at > after),
        Rule::At(wall) => wall_clock_to_utc(tz, *wall).filter(|at| *at > after),
        Rule::Interval { minutes } => next_interval(*minutes, anchor_ms, after),
        Rule::Hourly {
            every_hours,
            minute,
        } => first_after(tz, after, hourly::candidates(start, *every_hours, *minute)),
        Rule::Daily(time) => first_after(tz, after, days_from(start).map(|d| d.and_time(*time))),
        Rule::Weekly { days, time } => first_after(
            tz,
            after,
            days_from(start)
                .filter(|d| days.contains(&d.weekday().number_from_monday()))
                .map(|d| d.and_time(*time)),
        ),
        Rule::Monthly(rule) => first_after(tz, after, monthly_candidates(start, *rule)),
        Rule::Yearly { month, day, time } => first_after(
            tz,
            after,
            yearly::candidates(start.year(), *month, *day, *time),
        ),
    }
}

/// 第一个换成 UTC 后晚于 `after` 的候选墙钟时刻。
fn first_after<Z: TimeZone>(
    tz: &Z,
    after: DateTime<Utc>,
    candidates: impl Iterator<Item = NaiveDateTime>,
) -> Option<DateTime<Utc>> {
    candidates
        .filter_map(|naive| wall_clock_to_utc(tz, naive))
        .find(|at| *at > after)
}

/// 候选从 `after` 本地日期的前一天起：空洞顺延可能把前一天的候选推到当天。
fn search_start<Z: TimeZone>(tz: &Z, after: DateTime<Utc>) -> NaiveDate {
    let today = after.with_timezone(tz).date_naive();
    today.pred_opt().unwrap_or(today)
}

/// 从 `start` 起连续 [`CALENDAR_SEARCH_DAYS`] 天。
pub(crate) fn days_from(start: NaiveDate) -> impl Iterator<Item = NaiveDate> {
    start
        .iter_days()
        .take(usize::try_from(CALENDAR_SEARCH_DAYS).unwrap_or_default())
}

fn next_interval(minutes: u32, anchor_ms: i64, after: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let period = i64::from(minutes).checked_mul(MS_PER_MINUTE)?;
    if period <= 0 {
        return None;
    }
    let elapsed = after.timestamp_millis() - anchor_ms;
    let steps = if elapsed < 0 {
        1
    } else {
        elapsed.div_euclid(period) + 1
    };
    DateTime::from_timestamp_millis(anchor_ms.checked_add(steps.checked_mul(period)?)?)
}

/// 当月天数。
pub(crate) fn days_in_month(year: i32, month: u32) -> Option<u32> {
    let (next_year, next_month) = if month == MONTHS_PER_YEAR {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    Some(
        NaiveDate::from_ymd_opt(next_year, next_month, 1)?
            .pred_opt()?
            .day(),
    )
}

/// 每月提醒点：目标日钳到月末，减 `lead_days` 天，取 `HH:MM`；从 `start` 所在月起按月升序。
fn monthly_candidates(start: NaiveDate, rule: MonthlyRule) -> impl Iterator<Item = NaiveDateTime> {
    let first = start.year() * MONTHS_PER_YEAR as i32 + start.month0() as i32;
    (0..CALENDAR_SEARCH_MONTHS as i32).filter_map(move |offset| {
        let index = first + offset;
        let (year, month0) = (
            index.div_euclid(MONTHS_PER_YEAR as i32),
            index.rem_euclid(MONTHS_PER_YEAR as i32),
        );
        let month = u32::try_from(month0).ok()? + 1;
        let day = rule.day.min(days_in_month(year, month)?);
        let target = NaiveDate::from_ymd_opt(year, month, day)?;
        let remind = target.checked_sub_signed(Duration::days(i64::from(rule.lead_days)))?;
        remind.and_hms_opt(rule.hour, rule.minute, 0)
    })
}

/// 规则的最短周期（毫秒）；单次规则没有周期。日历规则一律按一天算（只用于 jitter 上限）。
pub(crate) fn period_ms(rule: &Rule) -> Option<i64> {
    match rule {
        Rule::Instant(_) | Rule::At(_) => None,
        Rule::Interval { minutes } => Some(i64::from(*minutes) * MS_PER_MINUTE),
        Rule::Hourly { every_hours, .. } => Some(i64::from(*every_hours) * MS_PER_HOUR),
        Rule::Daily(_) | Rule::Weekly { .. } | Rule::Monthly(_) | Rule::Yearly { .. } => {
            Some(MS_PER_DAY)
        }
    }
}

/// 按 schedule_id 哈希得到的固定延后（毫秒），只对重复规则生效：
/// `0..=min(JITTER_MAX, 周期 / JITTER_PERIOD_DIVISOR)`。
pub(crate) fn jitter_ms(schedule_id: &str, rule: &Rule) -> i64 {
    let Some(period) = period_ms(rule) else {
        return 0;
    };
    let cap = (THREAD_SCHEDULE_JITTER_MAX_SECONDS * MS_PER_SECOND)
        .min(period / THREAD_SCHEDULE_JITTER_PERIOD_DIVISOR);
    let Ok(cap) = u64::try_from(cap) else {
        return 0;
    };
    let digest = Sha256::digest(schedule_id.as_bytes());
    let mut head = [0u8; JITTER_DIGEST_BYTES];
    head.copy_from_slice(&digest[..JITTER_DIGEST_BYTES]);
    i64::try_from(u64::from_be_bytes(head) % (cap + 1)).unwrap_or_default()
}

#[cfg(test)]
#[path = "calendar_tests.rs"]
mod tests;
