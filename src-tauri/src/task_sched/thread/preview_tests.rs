use super::*;
use chrono_tz::Tz;

use crate::task_sched::thread::vocab::SUMMARY_PARAM_AT_MS as AT_MS;

fn utc(text: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(text)
        .unwrap()
        .with_timezone(&Utc)
}

fn wall(text: &str) -> NaiveDateTime {
    NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M").unwrap()
}

#[test]
fn far_once_shows_year_weekday_and_years_from_now() {
    let tz: Tz = "Asia/Shanghai".parse().unwrap();
    let rule = Rule::At(wall("2039-03-01T09:00"));
    let runs = next_runs(&rule, &tz, 0, 0, utc("2025-11-11T00:00:00Z"), None);
    assert_eq!(runs.len(), 1);
    let run = &runs[0];
    assert_eq!((run.year, run.month, run.day), (2039, 3, 1));
    // 2039-03-01 是周二。
    assert_eq!(run.weekday, 2);
    assert_eq!((run.hour, run.minute), (9, 0));
    assert_eq!(run.years_from_now, 13);
    assert!(run.show_years_from_now);
    assert_eq!(run.at_ms, utc("2039-03-01T01:00:00Z").timestamp_millis());
}

#[test]
fn near_runs_do_not_show_years_and_jitter_only_moves_at_ms() {
    let tz: Tz = "UTC".parse().unwrap();
    let rule = Rule::parse("daily", "09:00").unwrap();
    let runs = next_runs(&rule, &tz, 0, 1500, utc("2026-11-11T10:00:00Z"), None);
    assert_eq!(runs.len(), THREAD_SCHEDULE_NEXT_RUNS_COUNT);
    let first = &runs[0];
    assert_eq!((first.day, first.hour, first.minute), (12, 9, 0));
    assert_eq!(
        first.at_ms,
        utc("2026-11-12T09:00:00Z").timestamp_millis() + 1500
    );
    assert!(runs.iter().all(|run| !run.show_years_from_now));
    assert_eq!(runs[2].day, 14);
}

#[test]
fn first_slot_seeds_the_series() {
    let tz: Tz = "UTC".parse().unwrap();
    let rule = Rule::Interval { minutes: 10 };
    let slot = utc("2026-11-11T10:20:00Z");
    let runs = next_runs(
        &rule,
        &tz,
        slot.timestamp_millis(),
        0,
        utc("2026-11-11T10:15:00Z"),
        Some(slot),
    );
    let minutes: Vec<u32> = runs.iter().map(|run| run.minute).collect();
    assert_eq!(minutes, vec![20, 30, 40]);
}

#[test]
fn years_between_counts_whole_calendar_years() {
    let from = wall("2026-11-11T10:00");
    assert_eq!(years_between(from, wall("2027-11-11T09:59")), 0);
    assert_eq!(years_between(from, wall("2027-11-11T10:00")), 1);
    assert_eq!(years_between(from, wall("2041-11-11T10:00")), 15);
    assert_eq!(years_between(from, wall("2020-01-01T00:00")), 0);
    // 闰日起算：加一年钳到 2 月 28 日。
    assert_eq!(
        years_between(wall("2028-02-29T09:00"), wall("2029-02-28T09:00")),
        1
    );
}

#[test]
fn summaries_carry_i18n_key_and_params() {
    let tz: Tz = "UTC".parse().unwrap();
    let weekly = summary(&Rule::parse("daily", "weekly:1,5@09:00").unwrap(), &tz);
    assert_eq!(weekly.key, SUMMARY_WEEKLY);
    assert_eq!(weekly.params[SUMMARY_PARAM_DAYS], "1,5");
    assert_eq!(weekly.params[SUMMARY_PARAM_TIME], "09:00");
    let monthly = summary(&Rule::parse("daily", "monthly:1@0@08:05").unwrap(), &tz);
    assert_eq!(monthly.params[SUMMARY_PARAM_TIME], "08:05");
    let yearly = summary(&Rule::parse("daily", "yearly:02-29@09:00").unwrap(), &tz);
    assert_eq!(
        (
            yearly.params[SUMMARY_PARAM_MONTH].as_str(),
            yearly.params[SUMMARY_PARAM_DAY].as_str()
        ),
        ("2", "29")
    );
    let once = summary(&Rule::At(wall("2039-03-01T09:00")), &tz);
    assert_eq!(once.key, SUMMARY_ONCE);
    assert_eq!(
        once.params[AT_MS],
        utc("2039-03-01T09:00:00Z").timestamp_millis().to_string()
    );
}

#[test]
fn frequency_flags_interval_below_threshold_only() {
    assert_eq!(
        frequency(&Rule::Interval { minutes: 1 }),
        (true, Some(1440))
    );
    assert_eq!(
        frequency(&Rule::Interval { minutes: 15 }),
        (false, Some(96))
    );
    let hourly = |every_hours| Rule::Hourly {
        every_hours,
        minute: 0,
    };
    assert_eq!(frequency(&hourly(1)), (false, Some(24)));
    assert_eq!(frequency(&hourly(5)), (false, Some(5)));
    assert_eq!(frequency(&hourly(23)), (false, Some(2)));
    assert_eq!(
        frequency(&Rule::parse("daily", "09:00").unwrap()),
        (false, None)
    );
}
