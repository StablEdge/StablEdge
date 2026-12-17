//! `monthly:` 前缀调度规则测试（与前端 `scheduleRule.test.ts` 共用 fixture 对拍）。

use chrono::{DateTime, Duration as ChronoDuration, TimeZone, Utc};

use super::due::{miss_tolerance, next_due_after, parse_hhmm};
use super::monthly::{self, MonthlyRule, MONTHLY_EXPR_PREFIX, MONTHLY_MAX_LEAD_DAYS};
use crate::commands::task_storage::types::{TaskIndexEntry, TaskSchedule, TaskScheduleKind};

const SHARED_CASES: &str =
    include_str!("../../../src/features/task/templates/__fixtures__/scheduleCases.json");

fn daily(expr: &str, timezone: &str) -> TaskSchedule {
    TaskSchedule {
        kind: TaskScheduleKind::Daily,
        expr: expr.to_string(),
        timezone: timezone.to_string(),
    }
}

fn utc(text: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(text)
        .expect("rfc3339")
        .with_timezone(&Utc)
}

#[test]
fn constants_locked_with_frontend() {
    assert_eq!(MONTHLY_EXPR_PREFIX, "monthly:");
    assert_eq!(monthly::MONTHLY_MAX_DAY, 31);
    assert_eq!(MONTHLY_MAX_LEAD_DAYS, 28);
}

#[test]
fn shared_fixture_cases_match() {
    let fixture: serde_json::Value = serde_json::from_str(SHARED_CASES).expect("fixture json");
    let cases = fixture["cases"].as_array().expect("cases");
    assert!(!cases.is_empty());
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let schedule = daily(
            case["expr"].as_str().unwrap(),
            case["timezone"].as_str().unwrap(),
        );
        let mut now = utc(case["now"].as_str().unwrap());
        for expected in case["next"].as_array().unwrap() {
            let due = next_due_after(&schedule, now).unwrap_or_else(|| panic!("{name}: None"));
            assert_eq!(due, utc(expected.as_str().unwrap()), "case {name}");
            now = due;
        }
    }
    for expr in fixture["invalid"].as_array().expect("invalid") {
        let expr = expr.as_str().unwrap();
        assert!(monthly::parse_monthly(expr).is_none(), "{expr} 应非法");
        assert!(
            next_due_after(&daily(expr, "UTC"), Utc::now()).is_none(),
            "{expr} 不应调度"
        );
    }
}

#[test]
fn day_31_clamps_to_month_end() {
    let rule = monthly::parse_monthly("monthly:31@0@09:00").unwrap();
    assert_eq!(
        rule,
        MonthlyRule {
            day: 31,
            lead_days: 0,
            hour: 9,
            minute: 0
        }
    );
    // 平年 2 月 → 28 日；4 月 → 30 日；闰年 2 月 → 29 日。
    let feb = monthly::next_monthly_in(Utc, rule, utc("2027-02-01T00:00:00Z")).unwrap();
    assert_eq!(feb, Utc.with_ymd_and_hms(2027, 2, 28, 9, 0, 0).unwrap());
    let apr = monthly::next_monthly_in(Utc, rule, utc("2027-04-01T00:00:00Z")).unwrap();
    assert_eq!(apr, Utc.with_ymd_and_hms(2027, 4, 30, 9, 0, 0).unwrap());
    let leap = monthly::next_monthly_in(Utc, rule, utc("2028-02-01T00:00:00Z")).unwrap();
    assert_eq!(leap, Utc.with_ymd_and_hms(2028, 2, 29, 9, 0, 0).unwrap());
}

#[test]
fn lead_days_cross_month_and_year() {
    // 1 号提前 3 天：11-20 之后的下一次是 11-28（目标 12-01）。
    let lead = daily("monthly:1@3@10:00", "UTC");
    let due = next_due_after(&lead, utc("2026-11-20T00:00:00Z")).unwrap();
    assert_eq!(due, Utc.with_ymd_and_hms(2026, 11, 28, 10, 0, 0).unwrap());
    // 跨年：1 月 2 号提前 5 天 → 前一年 12-28。
    let year = daily("monthly:2@5@07:00", "UTC");
    let due = next_due_after(&year, utc("2026-12-27T08:00:00Z")).unwrap();
    assert_eq!(due, Utc.with_ymd_and_hms(2026, 12, 28, 7, 0, 0).unwrap());
}

#[test]
fn today_passed_moves_to_next_month() {
    let sched = daily("monthly:15@0@09:00", "UTC");
    let passed = next_due_after(&sched, utc("2026-11-15T09:00:00Z")).unwrap();
    assert_eq!(passed, Utc.with_ymd_and_hms(2026, 12, 15, 9, 0, 0).unwrap());
    let pending = next_due_after(&sched, utc("2026-11-15T08:59:00Z")).unwrap();
    assert_eq!(
        pending,
        Utc.with_ymd_and_hms(2026, 11, 15, 9, 0, 0).unwrap()
    );
}

#[test]
fn invalid_timezone_falls_back_to_local() {
    let due = next_due_after(&daily("monthly:15@0@09:00", "Not/AZone"), Utc::now());
    assert!(due.is_some());
}

#[test]
fn monthly_miss_tolerance_is_one_day() {
    assert_eq!(
        miss_tolerance(&daily("monthly:15@0@09:00", "UTC")),
        ChronoDuration::hours(24)
    );
}

/// 降级核查：同一份 index.json 混着旧 daily 任务和 monthly 前缀任务。
#[test]
fn mixed_index_old_and_new_versions() {
    let raw = r#"[
        {"id":"t_daily","name":"d","enabled":true,
         "schedule":{"kind":"daily","expr":"09:00","timezone":"UTC"},"updatedAt":"x"},
        {"id":"t_month","name":"m","enabled":true,
         "schedule":{"kind":"daily","expr":"monthly:31@3@09:00","timezone":"UTC"},"updatedAt":"x"},
        {"id":"t_interval","name":"i","enabled":true,
         "schedule":{"kind":"interval","expr":"5","timezone":""},"updatedAt":"x"}
    ]"#;
    // wire 形状不变：旧版的闭集枚举能完整解析整份索引。
    let entries: Vec<TaskIndexEntry> = serde_json::from_str(raw).expect("旧版 serde 形状可解析");
    let now = utc("2026-04-10T12:00:00Z");

    // 旧版 daily 分支等价于直接走 parse_hhmm：前缀 expr 返回 None，不 panic。
    assert!(parse_hhmm("monthly:31@3@09:00").is_none());
    let legacy: Vec<bool> = entries
        .iter()
        .map(|t| {
            let s = t.schedule.as_ref().unwrap();
            match s.kind {
                TaskScheduleKind::Daily => parse_hhmm(&s.expr).is_some(),
                TaskScheduleKind::Interval => true,
            }
        })
        .collect();
    assert_eq!(legacy, vec![true, false, true], "旧版只影响 monthly 这一条");

    // 新版：三条都能算出 next_due；monthly 在 4 月钳到 30 号再提前 3 天。
    let dues: Vec<_> = entries
        .iter()
        .map(|t| next_due_after(t.schedule.as_ref().unwrap(), now))
        .collect();
    assert_eq!(
        dues[0],
        Some(Utc.with_ymd_and_hms(2026, 4, 11, 9, 0, 0).unwrap())
    );
    assert_eq!(
        dues[1],
        Some(Utc.with_ymd_and_hms(2026, 4, 27, 9, 0, 0).unwrap())
    );
    assert_eq!(dues[2], Some(now + ChronoDuration::minutes(5)));
}
