//! 每 N 小时规则 `hourly:<N>@<MM>`：按登记时区的墙钟，每天从 00:MM 起每隔 N 小时一次
//! （N 取 1～23；24 不能被 N 整除时，当天最后一次与次日 00:MM 之间的间隔会短于 N 小时）。
//!
//! 夏令时：与其他日历规则同一套墙钟换算。拨快那一小时里的槽位顺延到拨快后的第一个有效时刻
//! （纽约春季 N=1、MM=15：01:15 → 03:00 → 03:15，当天少跑的那次挪到 03:00）；拨慢时重复的那一小时
//! 只跑较早的一次（纽约秋季 N=1、MM=15：00:15 → 01:15 EDT → 02:15 EST，01:15 EST 不跑）。

use chrono::{NaiveDate, NaiveDateTime};

use super::calendar::days_from;
use super::constants::HOURS_PER_DAY;

/// 从 `start` 起逐天列出 `HH:MM` 槽位（HH = 0, N, 2N, … < 24），按墙钟升序。
pub(crate) fn candidates(
    start: NaiveDate,
    every_hours: u32,
    minute: u32,
) -> impl Iterator<Item = NaiveDateTime> {
    let step = usize::try_from(every_hours.max(1)).unwrap_or(1);
    days_from(start).flat_map(move |date| {
        (0..HOURS_PER_DAY)
            .step_by(step)
            .filter_map(move |hour| date.and_hms_opt(hour, minute, 0))
    })
}

#[cfg(test)]
mod tests {
    use super::super::calendar::next_slot_after;
    use super::super::rule::Rule;
    use chrono::{DateTime, TimeZone, Utc};
    use chrono_tz::Tz;

    fn utc(y: i32, m: u32, d: u32, h: u32, min: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(y, m, d, h, min, 0).unwrap()
    }

    fn series(rule: &Rule, tz: &Tz, from: DateTime<Utc>, count: usize) -> Vec<DateTime<Utc>> {
        let mut out = Vec::new();
        let mut after = from;
        for _ in 0..count {
            let next = next_slot_after(rule, tz, 0, after).expect("next slot");
            out.push(next);
            after = next;
        }
        out
    }

    #[test]
    fn every_five_hours_restarts_from_midnight_each_day() {
        let tz: Tz = "Asia/Shanghai".parse().unwrap();
        let rule = Rule::Hourly {
            every_hours: 5,
            minute: 15,
        };
        // 上海 2027-01-01 21:00 之后：次日 00:15、05:15（20:15 之后不是 01:15，而是次日 00:15）。
        let got = series(&rule, &tz, utc(2027, 1, 1, 13, 0), 3);
        assert_eq!(
            got,
            vec![
                utc(2027, 1, 1, 16, 15),
                utc(2027, 1, 1, 21, 15),
                utc(2027, 1, 2, 2, 15)
            ]
        );
    }

    #[test]
    fn new_york_spring_forward_shifts_the_missing_hour() {
        let tz: Tz = "America/New_York".parse().unwrap();
        let rule = Rule::Hourly {
            every_hours: 1,
            minute: 15,
        };
        // 2027-03-14：01:15 EST(06:15Z) → 02:15 不存在，顺延到 03:00 EDT(07:00Z) → 03:15 EDT(07:15Z)。
        let got = series(&rule, &tz, utc(2027, 3, 14, 6, 0), 3);
        assert_eq!(
            got,
            vec![
                utc(2027, 3, 14, 6, 15),
                utc(2027, 3, 14, 7, 0),
                utc(2027, 3, 14, 7, 15)
            ]
        );
    }

    #[test]
    fn new_york_fall_back_runs_the_repeated_hour_once() {
        let tz: Tz = "America/New_York".parse().unwrap();
        let rule = Rule::Hourly {
            every_hours: 1,
            minute: 15,
        };
        // 2027-11-07：00:15 EDT(04:15Z) → 01:15 EDT(05:15Z) → 02:15 EST(07:15Z)。
        let got = series(&rule, &tz, utc(2027, 11, 7, 4, 0), 3);
        assert_eq!(
            got,
            vec![
                utc(2027, 11, 7, 4, 15),
                utc(2027, 11, 7, 5, 15),
                utc(2027, 11, 7, 7, 15)
            ]
        );
    }
}
