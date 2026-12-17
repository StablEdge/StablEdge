use super::*;
use crate::task_sched::thread::types::{HourlyWhen, MonthlyWhen, WeeklyWhen, YearlyWhen};

/// 15 年里含 2028 / 2032 / 2036 / 2040 四个闰日。
const FIFTEEN_YEARS_MINUTES_FROM_2026: u32 = (15 * 365 + 4) * 24 * 60;

fn utc(text: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(text)
        .unwrap()
        .with_timezone(&Utc)
}

fn code_of(result: Result<Normalized, ScheduleError>) -> &'static str {
    result.expect_err("should be rejected").code
}

fn expr_of(when: ScheduleWhen, timezone: &str, now: &str) -> String {
    normalize(&when, Some(timezone), utc(now))
        .expect("should normalize")
        .stored
        .rule_expr
}

#[test]
fn exactly_fifteen_years_passes_one_more_minute_is_too_far() {
    let now = utc("2026-11-11T10:00:30Z");
    let at = |text: &str| normalize(&ScheduleWhen::At(text.into()), Some("UTC"), now);
    assert!(at("2041-11-11T10:00").is_ok());
    assert_eq!(code_of(at("2041-11-11T10:01")), codes::SCHEDULE_TOO_FAR);
    let minutes = |n: u32| normalize(&ScheduleWhen::InMinutes(n), Some("UTC"), now);
    assert!(minutes(FIFTEEN_YEARS_MINUTES_FROM_2026).is_ok());
    assert_eq!(
        code_of(minutes(FIFTEEN_YEARS_MINUTES_FROM_2026 + 1)),
        codes::SCHEDULE_TOO_FAR
    );
    assert_eq!(code_of(minutes(u32::MAX)), codes::SCHEDULE_TOO_FAR);
}

#[test]
fn leap_day_registration_limit_clamps_to_feb_28() {
    let now = utc("2028-02-29T09:00:00Z");
    let at = |text: &str| normalize(&ScheduleWhen::At(text.into()), Some("UTC"), now);
    assert!(at("2043-02-28T09:00").is_ok());
    assert_eq!(code_of(at("2043-02-28T09:01")), codes::SCHEDULE_TOO_FAR);
    assert_eq!(code_of(at("2043-03-01T09:00")), codes::SCHEDULE_TOO_FAR);
    // 跨闰日的普通单次照常可约。
    assert!(at("2032-02-29T09:00").is_ok());
}

#[test]
fn past_and_zero_offsets_are_in_past() {
    let now = utc("2026-11-11T10:00:30Z");
    let at = |text: &str| normalize(&ScheduleWhen::At(text.into()), Some("UTC"), now);
    assert_eq!(code_of(at("2026-11-11T10:00")), codes::SCHEDULE_IN_PAST);
    assert_eq!(code_of(at("2020-01-01T00:00")), codes::SCHEDULE_IN_PAST);
    assert!(at("2026-11-11T10:01").is_ok());
    let zero = normalize(&ScheduleWhen::InMinutes(0), Some("UTC"), now);
    assert_eq!(code_of(zero), codes::SCHEDULE_IN_PAST);
}

#[test]
fn absolute_at_with_offset_is_stored_as_wall_clock_in_timezone() {
    let now = "2026-11-11T00:00:00Z";
    let shanghai = expr_of(
        ScheduleWhen::At("2039-03-01T09:00+08:00".into()),
        "Asia/Shanghai",
        now,
    );
    assert_eq!(shanghai, "at:2039-03-01T09:00");
    let tokyo = expr_of(
        ScheduleWhen::At("2039-03-01T09:00Z".into()),
        "Asia/Tokyo",
        now,
    );
    assert_eq!(tokyo, "at:2039-03-01T18:00");
    let seconds = expr_of(ScheduleWhen::At("2039-03-01T09:00:45".into()), "UTC", now);
    assert_eq!(seconds, "at:2039-03-01T09:00");
    let rfc = expr_of(
        ScheduleWhen::At("2039-03-01T09:00:00-05:00".into()),
        "UTC",
        now,
    );
    assert_eq!(rfc, "at:2039-03-01T14:00");
}

#[test]
fn relative_once_is_an_instant() {
    let stored = normalize(
        &ScheduleWhen::InMinutes(90),
        Some("UTC"),
        utc("2026-11-11T10:00:00Z"),
    )
    .unwrap()
    .stored;
    assert_eq!(stored.rule_kind, "once");
    let expected = utc("2026-11-11T11:30:00Z").timestamp_millis();
    assert_eq!(stored.rule_expr, format!("instant:{expected}"));
}

#[test]
fn recurring_forms_normalize_to_stored_expressions() {
    let now = "2026-11-11T00:00:00Z";
    assert_eq!(expr_of(ScheduleWhen::EveryMinutes(1), "UTC", now), "1");
    let hourly = HourlyWhen {
        every_hours: None,
        minute: 5,
    };
    assert_eq!(
        expr_of(ScheduleWhen::Hourly(hourly), "UTC", now),
        "hourly:1@05"
    );
    let weekly = WeeklyWhen {
        days: vec!["fri".into(), "MON".into(), "fri".into()],
        time: "9:00".into(),
    };
    assert_eq!(
        expr_of(ScheduleWhen::Weekly(weekly), "UTC", now),
        "weekly:1,5@09:00"
    );
    let monthly = MonthlyWhen {
        day: 31,
        time: "09:00".into(),
    };
    assert_eq!(
        expr_of(ScheduleWhen::Monthly(monthly), "UTC", now),
        "monthly:31@0@09:00"
    );
    let yearly = YearlyWhen {
        month: 2,
        day: 29,
        time: "09:00".into(),
    };
    assert_eq!(
        expr_of(ScheduleWhen::Yearly(yearly), "UTC", now),
        "yearly:02-29@09:00"
    );
}

#[test]
fn invalid_recurring_forms_are_rejected() {
    let now = utc("2026-11-11T00:00:00Z");
    let check = |when: ScheduleWhen| code_of(normalize(&when, Some("UTC"), now));
    assert_eq!(
        check(ScheduleWhen::EveryMinutes(0)),
        codes::SCHEDULE_INTERVAL_TOO_SHORT
    );
    let hourly = HourlyWhen {
        every_hours: Some(24),
        minute: 0,
    };
    assert_eq!(
        check(ScheduleWhen::Hourly(hourly)),
        codes::SCHEDULE_RULE_INVALID
    );
    let weekly = WeeklyWhen {
        days: vec!["someday".into()],
        time: "09:00".into(),
    };
    assert_eq!(
        check(ScheduleWhen::Weekly(weekly)),
        codes::SCHEDULE_RULE_INVALID
    );
    let empty = WeeklyWhen {
        days: Vec::new(),
        time: "09:00".into(),
    };
    assert_eq!(
        check(ScheduleWhen::Weekly(empty)),
        codes::SCHEDULE_RULE_INVALID
    );
    let yearly = YearlyWhen {
        month: 2,
        day: 30,
        time: "09:00".into(),
    };
    assert_eq!(
        check(ScheduleWhen::Yearly(yearly)),
        codes::SCHEDULE_RULE_INVALID
    );
    let monthly = MonthlyWhen {
        day: 0,
        time: "09:00".into(),
    };
    assert_eq!(
        check(ScheduleWhen::Monthly(monthly)),
        codes::SCHEDULE_RULE_INVALID
    );
    assert_eq!(
        check(ScheduleWhen::Daily("25:00".into())),
        codes::SCHEDULE_RULE_INVALID
    );
    let unknown_zone = normalize(&ScheduleWhen::Daily("09:00".into()), Some("Mars/Base"), now);
    assert_eq!(code_of(unknown_zone), codes::SCHEDULE_RULE_INVALID);
}
