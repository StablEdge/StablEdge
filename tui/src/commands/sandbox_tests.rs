use super::*;
use chrono::TimeZone;

fn now() -> DateTime<Local> {
    Local.with_ymd_and_hms(2025, 11, 29, 15, 0, 0).unwrap()
}

fn millis_before(seconds: i64) -> Value {
    json!((now() - chrono::Duration::seconds(seconds)).timestamp_millis())
}

fn checked(report: Value, checked_at: Value) -> Value {
    json!({"state": "checked", "checked_at": checked_at, "report": report})
}

#[test]
fn age_is_relative_and_falls_back_to_a_date() {
    assert_eq!(
        age_text(&millis_before(20), now()),
        Some(t("tui:sandbox.age.justNow"))
    );
    assert_eq!(
        age_text(&millis_before(3 * 60 + 5), now()),
        Some(t!("tui:sandbox.age.minutes", count = 3))
    );
    assert_eq!(
        age_text(&millis_before(5 * 3600), now()),
        Some(t!("tui:sandbox.age.hours", count = 5))
    );
    assert_eq!(
        age_text(&millis_before(2 * 86_400), now()),
        Some(t!("tui:sandbox.age.date", date = "11-27 15:00"))
    );
    assert_eq!(age_text(&Value::Null, now()), None);
    assert_eq!(age_text(&json!("不是时间"), now()), None);
}

#[test]
fn unchecked_tells_how_to_check() {
    let lines = status_lines(
        &json!({"state": "unchecked", "checked_at": null, "report": null}),
        now(),
    );
    assert_eq!(lines, [t("tui:sandbox.unchecked")]);
}

#[test]
fn not_applicable_is_never_shown_as_unusable() {
    let report = json!({"usable": false, "reason": "NOT_APPLICABLE", "system": "not_applicable"});
    assert!(status_lines(&checked(report, millis_before(60)), now()).is_empty());
}

#[test]
fn usable_report_carries_the_check_time() {
    let at = millis_before(120);
    let age = t!("tui:sandbox.age.minutes", count = 2);
    let report = json!({"usable": true, "reason": null, "system": "verified"});
    assert_eq!(
        status_lines(&checked(report, at.clone()), now()),
        [t!("tui:sandbox.passed", age = age)]
    );
    let report = json!({"usable": true, "reason": null, "system": "unverified"});
    assert_eq!(
        status_lines(&checked(report, Value::Null), now()),
        [t!("tui:sandbox.passedUnverified", age = "")]
    );
}

#[test]
fn unknown_reason_is_shown_as_is_with_apparmor_commands() {
    let report = json!({"usable": false, "reason": "SBX_SOMETHING_NEW", "system": "verified"});
    assert_eq!(
        status_lines(&checked(report, Value::Null), now()),
        [t!(
            "tui:sandbox.failed",
            reason = "SBX_SOMETHING_NEW",
            age = ""
        )]
    );
    let report = json!({
        "usable": false,
        "reason": "SBX_USERNS_APPARMOR",
        "system": "verified",
        "apparmor": {"facts": {}, "advice": "reload"},
    });
    let lines = status_lines(&checked(report, Value::Null), now());
    assert_eq!(lines.len(), 3);
    assert_eq!(lines[1], t("tui:sandbox.apparmor.commands"));
    assert_eq!(
        lines[2],
        "  sudo apparmor_parser -r /etc/apparmor.d/stabledge-sandbox"
    );
}

#[test]
fn apparmor_fixes_match_the_desktop_settings_page() {
    let packaged = "sudo apparmor_parser -r /usr/share/stabledge/apparmor/stabledge-sandbox && sudo install -m 644 /usr/share/stabledge/apparmor/stabledge-sandbox /etc/apparmor.d/stabledge-sandbox";
    assert_eq!(apparmor_fix("install").unwrap().commands, [packaged]);
    assert_eq!(
        apparmor_fix("restore_packaged").unwrap().commands,
        [packaged]
    );
    assert!(apparmor_fix("reinstall_package")
        .unwrap()
        .commands
        .is_empty());
    assert_eq!(apparmor_fix("enable").unwrap().commands.len(), 2);
    assert_eq!(apparmor_fix("something_new"), None);
}

fn remote(code: &str) -> RemoteError {
    RemoteError {
        code: code.to_owned(),
        message: "boom".to_owned(),
        ..RemoteError::default()
    }
}

#[test]
fn old_host_hides_the_line_and_timeouts_are_reported() {
    assert!(error_lines(&remote(codes::UNKNOWN_METHOD), true).is_empty());
    assert!(error_lines(&remote("OTHER"), false).is_empty());
    assert_eq!(
        error_lines(&remote(TIMED_OUT), true),
        [t("tui:sandbox.timeout")]
    );
    assert_eq!(
        error_lines(&remote("OTHER"), true),
        [t!("tui:sandbox.queryFailed", error = "boom")]
    );
}
