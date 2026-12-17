//! 调度时间计算：由 schedule 推导下一个到期点与错过判定窗口（设计 §7）。
//!
//! 纯函数，不碰存储与事件；tick loop（[`super::scheduler`]）与 monthly 对拍测试共用。

use chrono::{DateTime, Duration as ChronoDuration, TimeZone, Utc};

use super::constants::MIN_INTERVAL_MINUTES;
use super::monthly;
use crate::commands::task_storage::types::{TaskSchedule, TaskScheduleKind};

/// 错过判定的容忍窗口 = 一个调度周期（daily 即 24h；monthly 前缀同走 24h）。
pub(super) fn miss_tolerance(schedule: &TaskSchedule) -> ChronoDuration {
    match schedule.kind {
        TaskScheduleKind::Interval => {
            ChronoDuration::minutes(interval_minutes(&schedule.expr) as i64)
        }
        TaskScheduleKind::Daily => ChronoDuration::hours(24),
    }
}

fn interval_minutes(expr: &str) -> u64 {
    expr.trim()
        .parse::<u64>()
        .unwrap_or(MIN_INTERVAL_MINUTES)
        .max(MIN_INTERVAL_MINUTES)
}

/// 由 schedule 推导严格晚于 `now` 的下一个到期点；表达式非法返回 `None`。
pub(super) fn next_due_after(schedule: &TaskSchedule, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    match schedule.kind {
        TaskScheduleKind::Interval => {
            schedule.expr.trim().parse::<u64>().ok()?;
            Some(now + ChronoDuration::minutes(interval_minutes(&schedule.expr) as i64))
        }
        TaskScheduleKind::Daily if monthly::is_monthly_expr(&schedule.expr) => {
            monthly::next_due(schedule, now)
        }
        TaskScheduleKind::Daily => {
            let (hour, minute) = parse_hhmm(&schedule.expr)?;
            match schedule.timezone.parse::<chrono_tz::Tz>() {
                Ok(tz) => next_daily_in(tz, hour, minute, now),
                // 非法 / 缺省时区按本机本地时区兜底（不静默丢任务）。
                Err(_) => next_daily_in(chrono::Local, hour, minute, now),
            }
        }
    }
}

pub(super) fn parse_hhmm(expr: &str) -> Option<(u32, u32)> {
    let (h, m) = expr.trim().split_once(':')?;
    let hour = h.parse::<u32>().ok().filter(|v| *v < 24)?;
    let minute = m.parse::<u32>().ok().filter(|v| *v < 60)?;
    Some((hour, minute))
}

/// 目标时区内"下一个 HH:mm"（DST 空洞取 `earliest` 邻近有效解）。
fn next_daily_in<Tz: TimeZone>(
    tz: Tz,
    hour: u32,
    minute: u32,
    now: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    let local_now = now.with_timezone(&tz);
    let mut date = local_now.date_naive();
    for _ in 0..3 {
        if let Some(naive) = date.and_hms_opt(hour, minute, 0) {
            if let Some(candidate) = tz.from_local_datetime(&naive).earliest() {
                let utc = candidate.with_timezone(&Utc);
                if utc > now {
                    return Some(utc);
                }
            }
        }
        date = date.succ_opt()?;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schedule(kind: TaskScheduleKind, expr: &str, timezone: &str) -> TaskSchedule {
        TaskSchedule {
            kind,
            expr: expr.to_string(),
            timezone: timezone.to_string(),
        }
    }

    #[test]
    fn interval_next_due_and_clamp() {
        let now = Utc::now();
        let due = next_due_after(&schedule(TaskScheduleKind::Interval, "15", ""), now).unwrap();
        assert_eq!((due - now).num_minutes(), 15);
        // 0 / 非法表达式：0 clamp 到最小间隔；非数字返回 None。
        let due0 = next_due_after(&schedule(TaskScheduleKind::Interval, "0", ""), now).unwrap();
        assert_eq!((due0 - now).num_minutes(), MIN_INTERVAL_MINUTES as i64);
        assert!(next_due_after(&schedule(TaskScheduleKind::Interval, "abc", ""), now).is_none());
    }

    #[test]
    fn daily_next_due_in_timezone() {
        // 固定 now：2026-07-09 04:00 UTC = 上海 12:00。
        let now = Utc.with_ymd_and_hms(2026, 7, 9, 4, 0, 0).unwrap();
        let sched = schedule(TaskScheduleKind::Daily, "09:00", "Asia/Shanghai");
        // 上海 09:00 已过 → 次日 09:00（= UTC 01:00）。
        let due = next_due_after(&sched, now).unwrap();
        assert_eq!(due, Utc.with_ymd_and_hms(2026, 7, 10, 1, 0, 0).unwrap());

        let sched_later = schedule(TaskScheduleKind::Daily, "23:30", "Asia/Shanghai");
        let due_later = next_due_after(&sched_later, now).unwrap();
        assert_eq!(
            due_later,
            Utc.with_ymd_and_hms(2026, 7, 9, 15, 30, 0).unwrap()
        );
    }

    #[test]
    fn daily_rejects_invalid_expr() {
        let now = Utc::now();
        assert!(next_due_after(&schedule(TaskScheduleKind::Daily, "25:00", "UTC"), now).is_none());
        assert!(next_due_after(&schedule(TaskScheduleKind::Daily, "0900", "UTC"), now).is_none());
    }

    #[test]
    fn miss_tolerance_matches_period() {
        assert_eq!(
            miss_tolerance(&schedule(TaskScheduleKind::Interval, "5", "")),
            ChronoDuration::minutes(5)
        );
        assert_eq!(
            miss_tolerance(&schedule(TaskScheduleKind::Daily, "09:00", "UTC")),
            ChronoDuration::hours(24)
        );
    }
}
