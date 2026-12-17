use super::*;
use chrono::{FixedOffset, NaiveTime};
use chrono_tz::Tz;

const SHARED_CASES: &str =
    include_str!("../../../../src/features/task/templates/__fixtures__/scheduleCases.json");

fn utc(text: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(text)
        .expect("rfc3339")
        .with_timezone(&Utc)
}

fn tz(name: &str) -> Tz {
    name.parse().expect("iana timezone")
}

/// 从 `now` 起逐个推算，和期望序列逐项比对。
fn assert_series(name: &str, rule: &Rule, zone: &Tz, anchor_ms: i64, now: &str, next: &[String]) {
    let mut after = utc(now);
    for expected in next {
        let got = next_slot_after(rule, zone, anchor_ms, after)
            .unwrap_or_else(|| panic!("{name}: no next after {after}"));
        assert_eq!(got, utc(expected), "case {name}");
        after = got;
    }
}

fn strings(value: &serde_json::Value) -> Vec<String> {
    value
        .as_array()
        .expect("array")
        .iter()
        .map(|item| item.as_str().expect("string").to_owned())
        .collect()
}

/// 任务中心的共享用例（monthly / daily，不涉及夏令时空洞）在对话定时引擎下结果一致。
#[test]
fn task_center_shared_cases_match_this_engine() {
    let fixture: serde_json::Value = serde_json::from_str(SHARED_CASES).expect("fixture json");
    for case in fixture["cases"].as_array().expect("cases") {
        let name = case["name"].as_str().unwrap();
        let rule = Rule::parse("daily", case["expr"].as_str().unwrap())
            .unwrap_or_else(|| panic!("{name}: rule"));
        let zone = tz(case["timezone"].as_str().unwrap());
        let next = strings(&case["next"]);
        assert_series(name, &rule, &zone, 0, case["now"].as_str().unwrap(), &next);
    }
}

/// 对话定时独有的用例（weekly / yearly / hourly / 1 分钟 interval / 夏令时），前端任务中心不读这个键。
#[test]
fn thread_schedule_shared_cases_match() {
    let fixture: serde_json::Value = serde_json::from_str(SHARED_CASES).expect("fixture json");
    let cases = fixture["thread_schedule_cases"]
        .as_array()
        .expect("thread_schedule_cases");
    assert!(!cases.is_empty());
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let rule = Rule::parse(
            case["rule_kind"].as_str().unwrap(),
            case["rule_expr"].as_str().unwrap(),
        )
        .unwrap_or_else(|| panic!("{name}: rule"));
        let anchor_ms = case["anchor"]
            .as_str()
            .map(|text| utc(text).timestamp_millis())
            .unwrap_or_default();
        let zone = tz(case["timezone"].as_str().unwrap());
        let next = strings(&case["next"]);
        assert_series(
            name,
            &rule,
            &zone,
            anchor_ms,
            case["now"].as_str().unwrap(),
            &next,
        );
        if rule.is_once() {
            let last = utc(next.last().expect("once has one run"));
            assert!(
                next_slot_after(&rule, &zone, anchor_ms, last).is_none(),
                "{name}"
            );
        }
    }
}

#[test]
fn interval_is_aligned_to_the_anchor() {
    let rule = Rule::Interval { minutes: 30 };
    let anchor = utc("2027-01-01T00:10:00Z").timestamp_millis();
    let zone = tz("UTC");
    // 登记前 / 恰在锚点：第一槽是锚点后一个周期。
    let before = next_slot_after(&rule, &zone, anchor, utc("2027-01-01T00:00:00Z"));
    assert_eq!(before, Some(utc("2027-01-01T00:40:00Z")));
    let at_anchor = next_slot_after(&rule, &zone, anchor, utc("2027-01-01T00:10:00Z"));
    assert_eq!(at_anchor, Some(utc("2027-01-01T00:40:00Z")));
    // 错过很多个周期：一步到 after 之后最近的槽位。
    let late = next_slot_after(&rule, &zone, anchor, utc("2027-01-03T05:41:00Z"));
    assert_eq!(late, Some(utc("2027-01-03T06:10:00Z")));
}

#[test]
fn weekly_skips_unlisted_days() {
    let rule = Rule::parse("daily", "weekly:3@09:00").unwrap();
    let zone = tz("UTC");
    // 2027-01-06 是周三：当天 09:00 之后 → 下周三。
    let got = next_slot_after(&rule, &zone, 0, utc("2027-01-06T09:00:00Z"));
    assert_eq!(got, Some(utc("2027-01-13T09:00:00Z")));
}

#[test]
fn absolute_once_follows_timezone_rule_changes() {
    let wall = NaiveDateTime::parse_from_str("2039-03-01T09:00", "%Y-%m-%dT%H:%M").unwrap();
    let rule = Rule::At(wall);
    let now = utc("2026-11-11T00:00:00Z");
    let old_rules = FixedOffset::east_opt(8 * 3600).unwrap();
    let new_rules = FixedOffset::east_opt(9 * 3600).unwrap();
    assert_eq!(
        next_slot_after(&rule, &old_rules, 0, now),
        Some(utc("2039-03-01T01:00:00Z"))
    );
    // 同一墙钟在新规则下重算，UTC 提前一小时；墙钟不变。
    assert_eq!(
        next_slot_after(&rule, &new_rules, 0, now),
        Some(utc("2039-03-01T00:00:00Z"))
    );
    assert!(next_slot_after(&rule, &new_rules, 0, utc("2039-03-01T00:00:00Z")).is_none());
}

#[test]
fn relative_once_fires_once() {
    let at = utc("2027-01-01T00:00:00Z");
    let rule = Rule::Instant(at.timestamp_millis());
    let zone = tz("UTC");
    assert_eq!(
        next_slot_after(&rule, &zone, 0, utc("2026-12-31T23:59:00Z")),
        Some(at)
    );
    assert!(next_slot_after(&rule, &zone, 0, at).is_none());
}

#[test]
fn leap_day_daily_rule_crosses_feb_29() {
    let rule = Rule::Daily(NaiveTime::from_hms_opt(23, 30, 0).unwrap());
    let zone = tz("UTC");
    let got = next_slot_after(&rule, &zone, 0, utc("2028-02-28T23:30:00Z"));
    assert_eq!(got, Some(utc("2028-02-29T23:30:00Z")));
    let after = next_slot_after(&rule, &zone, 0, utc("2028-02-29T23:30:00Z"));
    assert_eq!(after, Some(utc("2028-03-01T23:30:00Z")));
}

#[test]
fn jitter_is_stable_bounded_and_only_for_recurring() {
    let daily = Rule::parse("daily", "09:00").unwrap();
    let first = jitter_ms("sched-a", &daily);
    assert_eq!(first, jitter_ms("sched-a", &daily));
    assert!((0..=THREAD_SCHEDULE_JITTER_MAX_SECONDS * MS_PER_SECOND).contains(&first));
    let every_minute = Rule::Interval { minutes: 1 };
    for id in ["a", "b", "c", "d", "e"] {
        let value = jitter_ms(id, &every_minute);
        assert!(
            value <= MS_PER_MINUTE / THREAD_SCHEDULE_JITTER_PERIOD_DIVISOR,
            "{id}"
        );
    }
    assert_eq!(jitter_ms("sched-a", &Rule::Instant(1)), 0);
}

#[test]
fn days_in_month_handles_leap_years() {
    assert_eq!(days_in_month(2028, 2), Some(29));
    assert_eq!(days_in_month(2027, 2), Some(28));
    assert_eq!(days_in_month(2027, 12), Some(31));
}
