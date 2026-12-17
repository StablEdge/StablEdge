//! 时区：IANA 名解析、本机时区，以及墙钟时刻换 UTC 的夏令时规则（空洞顺延、重叠取较早）。
//!
//! 换算对任意 [`TimeZone`] 泛型，测试可用 `FixedOffset` 模拟「时区规则变了」后的重算。

use chrono::{DateTime, Duration, NaiveDateTime, TimeZone, Utc};
use chrono_tz::Tz;

use super::codes;
use super::constants::{
    DST_GAP_MAX_SHIFT_MINUTES, DST_GAP_SHIFT_STEP_MINUTES, DST_OVERLAP_TAKE_EARLIER,
    THREAD_SCHEDULE_FALLBACK_TIMEZONE,
};
use super::types::ScheduleError;

/// 本机 IANA 时区名；取不到或 chrono-tz 不认识时用 [`THREAD_SCHEDULE_FALLBACK_TIMEZONE`]。
pub(crate) fn local_timezone_name() -> String {
    iana_time_zone::get_timezone()
        .ok()
        .filter(|name| name.parse::<Tz>().is_ok())
        .unwrap_or_else(|| THREAD_SCHEDULE_FALLBACK_TIMEZONE.to_owned())
}

/// 入参 `timezone`：缺省或空白取本机时区；给了但不认识返回 `SCHEDULE_RULE_INVALID`。
pub(crate) fn resolve_requested(requested: Option<&str>) -> Result<(String, Tz), ScheduleError> {
    let name = match requested.map(str::trim).filter(|name| !name.is_empty()) {
        Some(name) => name.to_owned(),
        None => local_timezone_name(),
    };
    let tz = name.parse::<Tz>().map_err(|_| {
        ScheduleError::new(
            codes::SCHEDULE_RULE_INVALID,
            format!("unknown timezone {name}"),
        )
    })?;
    Ok((tz.name().to_owned(), tz))
}

/// 已落库的时区名；登记时已校验，读不出来（时区库删了这个名字）时按兜底时区算并记 warn。
pub(crate) fn stored(name: &str) -> Tz {
    name.parse::<Tz>().unwrap_or_else(|_| {
        tracing::warn!(timezone = name, "thread_schedule.timezone_unknown");
        THREAD_SCHEDULE_FALLBACK_TIMEZONE
            .parse::<Tz>()
            .unwrap_or(Tz::UTC)
    })
}

/// 墙钟时刻换 UTC：重叠段取较早一次（[`DST_OVERLAP_TAKE_EARLIER`]）；空洞里不存在的时刻
/// 顺延到拨快后的第一个有效时刻（逐 [`DST_GAP_SHIFT_STEP_MINUTES`] 分钟探测）。
pub(crate) fn wall_clock_to_utc<Z: TimeZone>(
    tz: &Z,
    naive: NaiveDateTime,
) -> Option<DateTime<Utc>> {
    let step = Duration::minutes(DST_GAP_SHIFT_STEP_MINUTES);
    let mut probe = naive;
    let mut shifted = 0;
    loop {
        let mapped = tz.from_local_datetime(&probe);
        let picked = if DST_OVERLAP_TAKE_EARLIER {
            mapped.earliest()
        } else {
            mapped.latest()
        };
        if let Some(local) = picked {
            return Some(local.with_timezone(&Utc));
        }
        shifted += DST_GAP_SHIFT_STEP_MINUTES;
        if shifted > DST_GAP_MAX_SHIFT_MINUTES {
            return None;
        }
        probe = probe.checked_add_signed(step)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{FixedOffset, NaiveDate};

    fn naive(y: i32, m: u32, d: u32, h: u32, min: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(y, m, d)
            .unwrap()
            .and_hms_opt(h, min, 0)
            .unwrap()
    }

    fn utc(y: i32, m: u32, d: u32, h: u32, min: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(y, m, d, h, min, 0).unwrap()
    }

    #[test]
    fn new_york_gap_shifts_to_first_valid_minute_after_spring_forward() {
        let tz: Tz = "America/New_York".parse().unwrap();
        // 2027-03-14 02:00 拨到 03:00：02:30 不存在 → 03:00 EDT = 07:00Z。
        let got = wall_clock_to_utc(&tz, naive(2027, 3, 14, 2, 30)).unwrap();
        assert_eq!(got, utc(2027, 3, 14, 7, 0));
    }

    #[test]
    fn new_york_overlap_takes_the_earlier_instant() {
        let tz: Tz = "America/New_York".parse().unwrap();
        // 2027-11-07 01:30 出现两次（EDT / EST），取 EDT 那次 = 05:30Z。
        let got = wall_clock_to_utc(&tz, naive(2027, 11, 7, 1, 30)).unwrap();
        assert_eq!(got, utc(2027, 11, 7, 5, 30));
    }

    #[test]
    fn london_gap_and_overlap() {
        let tz: Tz = "Europe/London".parse().unwrap();
        // 2027-03-28 01:00 拨到 02:00：01:15 不存在 → 02:00 BST = 01:00Z。
        assert_eq!(
            wall_clock_to_utc(&tz, naive(2027, 3, 28, 1, 15)).unwrap(),
            utc(2027, 3, 28, 1, 0)
        );
        // 2027-10-31 01:30 出现两次（BST / GMT），取 BST 那次 = 00:30Z。
        assert_eq!(
            wall_clock_to_utc(&tz, naive(2027, 10, 31, 1, 30)).unwrap(),
            utc(2027, 10, 31, 0, 30)
        );
    }

    #[test]
    fn fixed_offset_change_moves_the_same_wall_clock() {
        let before = FixedOffset::east_opt(8 * 3600).unwrap();
        let after = FixedOffset::east_opt(9 * 3600).unwrap();
        let wall = naive(2039, 3, 1, 9, 0);
        assert_eq!(
            wall_clock_to_utc(&before, wall).unwrap(),
            utc(2039, 3, 1, 1, 0)
        );
        assert_eq!(
            wall_clock_to_utc(&after, wall).unwrap(),
            utc(2039, 3, 1, 0, 0)
        );
    }

    #[test]
    fn requested_timezone_is_validated_and_defaults_to_local() {
        let (name, _) = resolve_requested(Some(" Asia/Shanghai ")).unwrap();
        assert_eq!(name, "Asia/Shanghai");
        let error = resolve_requested(Some("Mars/Base")).unwrap_err();
        assert_eq!(error.code, codes::SCHEDULE_RULE_INVALID);
        let (local, _) = resolve_requested(None).unwrap();
        assert!(local.parse::<Tz>().is_ok());
        assert_eq!(stored("Mars/Base"), Tz::UTC);
    }
}
