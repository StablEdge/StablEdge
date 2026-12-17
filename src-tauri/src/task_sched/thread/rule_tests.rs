use super::*;

fn round_trip(kind: &str, expr: &str) -> Rule {
    let rule = Rule::parse(kind, expr).unwrap_or_else(|| panic!("{kind} {expr} should parse"));
    let (formatted_kind, formatted_expr) = rule.format();
    assert_eq!((formatted_kind, formatted_expr.as_str()), (kind, expr));
    rule
}

#[test]
fn every_stored_form_round_trips() {
    assert_eq!(
        round_trip("once", "instant:1700000000000"),
        Rule::Instant(1_700_000_000_000)
    );
    assert!(matches!(
        round_trip("once", "at:2039-03-01T09:00"),
        Rule::At(_)
    ));
    assert_eq!(round_trip("interval", "30"), Rule::Interval { minutes: 30 });
    assert_eq!(
        round_trip("daily", "hourly:2@05"),
        Rule::Hourly {
            every_hours: 2,
            minute: 5
        }
    );
    assert!(matches!(round_trip("daily", "09:00"), Rule::Daily(_)));
    assert!(matches!(
        round_trip("daily", "weekly:1,5@09:00"),
        Rule::Weekly { .. }
    ));
    assert!(matches!(
        round_trip("daily", "monthly:31@0@09:00"),
        Rule::Monthly(_)
    ));
    assert!(matches!(
        round_trip("daily", "yearly:02-29@09:00"),
        Rule::Yearly {
            month: 2,
            day: 29,
            ..
        }
    ));
}

#[test]
fn weekly_days_are_sorted_and_deduplicated() {
    let rule = Rule::parse("daily", "weekly:5,1,5@09:00").unwrap();
    assert_eq!(rule.format().1, "weekly:1,5@09:00");
}

#[test]
fn malformed_rules_are_rejected() {
    for (kind, expr) in [
        ("once", "instant:abc"),
        ("once", "at:2039-03-01 09:00"),
        ("once", "tomorrow"),
        ("interval", "0"),
        ("interval", "-5"),
        ("daily", "24:00"),
        ("daily", "9:60"),
        ("daily", "hourly:0@15"),
        ("daily", "hourly:24@15"),
        ("daily", "hourly:1@60"),
        ("daily", "hourly:+1@15"),
        ("daily", "weekly:0@09:00"),
        ("daily", "weekly:8@09:00"),
        ("daily", "weekly:@09:00"),
        ("daily", "yearly:02-30@09:00"),
        ("daily", "yearly:13-01@09:00"),
        ("daily", "yearly:04-31@09:00"),
        ("daily", "monthly:32@0@09:00"),
        ("cron", "* * * * *"),
    ] {
        assert!(Rule::parse(kind, expr).is_none(), "{kind} {expr}");
    }
}

#[test]
fn helpers_validate_ranges() {
    assert!(valid_hourly(1, 0) && valid_hourly(23, 59));
    assert!(!valid_hourly(0, 0) && !valid_hourly(24, 0) && !valid_hourly(1, 60));
    assert!(valid_month_day(2, 29) && !valid_month_day(2, 30) && !valid_month_day(0, 1));
    assert_eq!(weekday_number("Mon"), Some(1));
    assert_eq!(weekday_number("sun"), Some(7));
    assert_eq!(weekday_number("funday"), None);
    assert_eq!(parse_hhmm("7:05").map(hhmm).as_deref(), Some("07:05"));
}
