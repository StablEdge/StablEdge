//! 每年规则 `yearly:MM-DD@HH:MM`：每年 `month` 月 `day` 日的 `HH:MM`（登记时区墙钟）。
//! 2 月 29 日在平年取 2 月 28 日（闰年照常 29 日）；夏令时同其他日历规则。

use chrono::{NaiveDate, NaiveDateTime, NaiveTime};

use super::calendar::days_in_month;
use super::constants::CALENDAR_SEARCH_YEARS;

/// 从 `start_year` 起逐年列出触发时刻（日钳到当月天数），按墙钟升序。
pub(crate) fn candidates(
    start_year: i32,
    month: u32,
    day: u32,
    time: NaiveTime,
) -> impl Iterator<Item = NaiveDateTime> {
    (start_year..start_year + CALENDAR_SEARCH_YEARS).filter_map(move |year| {
        let clamped = day.min(days_in_month(year, month)?);
        NaiveDate::from_ymd_opt(year, month, clamped).map(|date| date.and_time(time))
    })
}

#[cfg(test)]
mod tests {
    use super::super::calendar::next_slot_after;
    use super::super::rule::Rule;
    use chrono::{DateTime, NaiveTime, TimeZone, Utc};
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

    fn nine() -> NaiveTime {
        NaiveTime::from_hms_opt(9, 0, 0).unwrap()
    }

    #[test]
    fn feb_29_alternates_between_leap_and_common_years() {
        let tz: Tz = "Asia/Shanghai".parse().unwrap();
        let rule = Rule::Yearly {
            month: 2,
            day: 29,
            time: nine(),
        };
        // 2027 平年 → 2/28；2028 闰年 → 2/29；2029、2030、2031 平年 → 2/28；2032 闰年 → 2/29。
        let got = series(&rule, &tz, utc(2026, 6, 1, 0, 0), 6);
        assert_eq!(
            got,
            vec![
                utc(2027, 2, 28, 1, 0),
                utc(2028, 2, 29, 1, 0),
                utc(2029, 2, 28, 1, 0),
                utc(2030, 2, 28, 1, 0),
                utc(2031, 2, 28, 1, 0),
                utc(2032, 2, 29, 1, 0),
            ]
        );
    }

    #[test]
    fn same_day_later_time_fires_this_year_otherwise_next_year() {
        let tz: Tz = "UTC".parse().unwrap();
        let rule = Rule::Yearly {
            month: 11,
            day: 11,
            time: nine(),
        };
        assert_eq!(
            next_slot_after(&rule, &tz, 0, utc(2026, 11, 11, 8, 59)),
            Some(utc(2026, 11, 11, 9, 0))
        );
        assert_eq!(
            next_slot_after(&rule, &tz, 0, utc(2026, 11, 11, 9, 0)),
            Some(utc(2027, 11, 11, 9, 0))
        );
    }

    #[test]
    fn yearly_in_new_york_dst_gap_shifts_forward() {
        let tz: Tz = "America/New_York".parse().unwrap();
        let rule = Rule::Yearly {
            month: 3,
            day: 14,
            time: NaiveTime::from_hms_opt(2, 30, 0).unwrap(),
        };
        // 2027-03-14 02:30 不存在 → 03:00 EDT = 07:00Z。
        assert_eq!(
            next_slot_after(&rule, &tz, 0, utc(2027, 1, 1, 0, 0)),
            Some(utc(2027, 3, 14, 7, 0))
        );
    }
}
