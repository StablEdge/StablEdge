//! 每月定点调度规则（交租 / 还款 / 续费提醒模板）。
//!
//! wire 兼容：`TaskSchedule.kind` 仍写 `daily`，`expr` 写成
//! `monthly:<day>@<lead_days>@<HH:MM>`。不新增 `TaskScheduleKind` 变体，是因为旧版
//! 整份 `index.json` 按闭集枚举反序列化，一个未知 kind 就会让所有任务不可见；前缀方案
//! 下旧版的 `parse_hhmm` 只会对这一条返回 `None`（warn 后跳过），其余任务照常调度。
//!
//! 语义：`day` 取 1-31，超过当月天数钳到月末；提醒时刻 = 钳制后的目标日减
//! `lead_days` 天，再取 `HH:MM`，可以跨月、跨年。前缀与上限常量和前端
//! `src/features/task/templates/scheduleRule.ts` 同值。

use chrono::{DateTime, Datelike, Duration as ChronoDuration, NaiveDate, TimeZone, Utc};

use crate::commands::task_storage::types::TaskSchedule;

/// 每月规则在 daily expr 里的前缀。
pub(crate) const MONTHLY_EXPR_PREFIX: &str = "monthly:";
/// 目标日上限（超出当月天数时钳到月末）。
pub(crate) const MONTHLY_MAX_DAY: u32 = 31;
/// 提前天数上限：不超过最短月份天数，保证提醒点随目标月单调递增。
pub(crate) const MONTHLY_MAX_LEAD_DAYS: u32 = 28;
/// expr 内各段分隔符。
const MONTHLY_FIELD_SEPARATOR: char = '@';
/// 向后搜索的目标月数上限（当月 + 一年，足以覆盖跨年和提前天数）。
const MONTHLY_SEARCH_MONTHS: u32 = 14;
const MONTHS_PER_YEAR: u32 = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct MonthlyRule {
    pub day: u32,
    pub lead_days: u32,
    pub hour: u32,
    pub minute: u32,
}

pub(crate) fn is_monthly_expr(expr: &str) -> bool {
    expr.trim().starts_with(MONTHLY_EXPR_PREFIX)
}

/// 解析 `monthly:<day>@<lead_days>@<HH:MM>`；任一段非法返回 `None`。
pub(crate) fn parse_monthly(expr: &str) -> Option<MonthlyRule> {
    let body = expr.trim().strip_prefix(MONTHLY_EXPR_PREFIX)?;
    let mut parts = body.split(MONTHLY_FIELD_SEPARATOR);
    let day = parts.next()?.parse::<u32>().ok()?;
    let lead_days = parts.next()?.parse::<u32>().ok()?;
    let (h, m) = parts.next()?.split_once(':')?;
    if parts.next().is_some()
        || !(1..=MONTHLY_MAX_DAY).contains(&day)
        || lead_days > MONTHLY_MAX_LEAD_DAYS
    {
        return None;
    }
    let hour = h.parse::<u32>().ok().filter(|v| *v < 24)?;
    let minute = m.parse::<u32>().ok().filter(|v| *v < 60)?;
    Some(MonthlyRule {
        day,
        lead_days,
        hour,
        minute,
    })
}

/// scheduler 入口：带 `monthly:` 前缀的 daily schedule 的下一到期点。
///
/// 时区非法 / 缺省时与 daily 一致按本机本地时区兜底。
pub(crate) fn next_due(schedule: &TaskSchedule, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let rule = parse_monthly(&schedule.expr)?;
    match schedule.timezone.parse::<chrono_tz::Tz>() {
        Ok(tz) => next_monthly_in(tz, rule, now),
        Err(_) => next_monthly_in(chrono::Local, rule, now),
    }
}

/// 目标时区内严格晚于 `now` 的下一个提醒时刻（DST 空洞的那个月跳过）。
pub(crate) fn next_monthly_in<Tz: TimeZone>(
    tz: Tz,
    rule: MonthlyRule,
    now: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    let local_now = now.with_timezone(&tz);
    let (mut year, mut month) = (local_now.year(), local_now.month());
    for _ in 0..MONTHLY_SEARCH_MONTHS {
        if let Some(utc) = reminder_in_month(&tz, rule, year, month) {
            if utc > now {
                return Some(utc);
            }
        }
        if month == MONTHS_PER_YEAR {
            year += 1;
            month = 1;
        } else {
            month += 1;
        }
    }
    None
}

fn reminder_in_month<Tz: TimeZone>(
    tz: &Tz,
    rule: MonthlyRule,
    year: i32,
    month: u32,
) -> Option<DateTime<Utc>> {
    let day = rule.day.min(days_in_month(year, month)?);
    let target = NaiveDate::from_ymd_opt(year, month, day)?;
    let remind = target.checked_sub_signed(ChronoDuration::days(i64::from(rule.lead_days)))?;
    let naive = remind.and_hms_opt(rule.hour, rule.minute, 0)?;
    let local = tz.from_local_datetime(&naive).earliest()?;
    Some(local.with_timezone(&Utc))
}

fn days_in_month(year: i32, month: u32) -> Option<u32> {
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
