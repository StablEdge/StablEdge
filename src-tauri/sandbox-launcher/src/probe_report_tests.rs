//! 报告的拼法（`render`）。原因码怎么得出在 probe_tests.rs。

use super::test_support::*;
use super::*;

#[test]
fn report_has_every_key_once_in_order() {
    let report = render(&usable(), REASON_OK);
    assert!(report.ends_with('\n'));
    let keys: Vec<&str> = report
        .lines()
        .map(|line| line.split_once('=').expect("每行都是 键=值").0)
        .collect();
    assert_eq!(keys, KEYS);
}

#[test]
fn report_for_a_usable_machine() {
    let report = render(&usable(), REASON_OK);
    let expected = [
        ("probe_version", "1"),
        ("launcher_version", env!("CARGO_PKG_VERSION")),
        ("proto", "2"),
        ("usable", "yes"),
        ("reason", "OK"),
        ("landlock_abi", "4"),
        ("bwrap_state", "ok"),
        ("bwrap_path", BWRAP),
        ("bwrap_version", BWRAP_VERSION),
        ("bwrap_setuid", "no"),
        ("apparmor_restrict_userns", "1"),
        ("apparmor_label", ALLOWED_LABEL),
        ("max_user_namespaces", "62000"),
        ("unprivileged_userns_clone", "1"),
        ("selftest", "ok"),
        ("detail", ""),
    ];
    for (key, value) in expected {
        assert_eq!(value_of(&report, key), value, "键 {key}");
    }
}

#[test]
fn report_for_a_machine_without_bwrap() {
    let facts = Facts {
        bwrap_state: BwrapState::Missing,
        bwrap_path: None,
        bwrap_version: None,
        bwrap_features: None,
        apparmor_restrict_userns: None,
        apparmor_label: None,
        max_user_namespaces: None,
        unprivileged_userns_clone: None,
        selftest: SelfTest::Skipped,
        detail: "找不到 bubblewrap".to_string(),
        ..usable()
    };
    let reason = decide(&facts);
    let report = render(&facts, reason);
    let expected = [
        ("usable", "no"),
        ("reason", REASON_BWRAP_NOT_FOUND),
        ("bwrap_state", "missing"),
        ("bwrap_path", ""),
        ("bwrap_version", ""),
        ("apparmor_restrict_userns", ABSENT),
        ("apparmor_label", ABSENT),
        ("max_user_namespaces", ABSENT),
        ("unprivileged_userns_clone", ABSENT),
        ("selftest", "skipped"),
        ("detail", "找不到 bubblewrap"),
    ];
    for (key, value) in expected {
        assert_eq!(value_of(&report, key), value, "键 {key}");
    }
}

#[test]
fn report_states_untrusted_setuid_and_failed() {
    let facts = Facts {
        bwrap_state: BwrapState::Untrusted,
        bwrap_setuid: true,
        selftest: SelfTest::Failed,
        ..usable()
    };
    let report = render(&facts, REASON_BWRAP_UNTRUSTED);
    assert_eq!(value_of(&report, "bwrap_state"), "untrusted");
    assert_eq!(value_of(&report, "bwrap_setuid"), "yes");
    assert_eq!(value_of(&report, "selftest"), "failed");
    assert_eq!(value_of(&report, "usable"), "no");
}

#[test]
fn line_breaks_in_values_do_not_add_lines() {
    let facts = Facts {
        apparmor_label: Some("a\nusable=yes".to_string()),
        detail: "第一行\r\n第二行".to_string(),
        selftest: SelfTest::Failed,
        ..usable()
    };
    let report = render(&facts, REASON_SELFTEST_FAILED);
    assert_eq!(report.lines().count(), KEYS.len());
    assert_eq!(value_of(&report, "usable"), "no");
    assert_eq!(value_of(&report, "apparmor_label"), "a usable=yes");
    assert_eq!(value_of(&report, "detail"), "第一行  第二行");
}
