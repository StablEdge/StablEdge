//! 由事实得出原因码（`decide`）。报告的拼法在 probe_report_tests.rs。

use super::test_support::*;
use super::*;

#[test]
fn ok_requires_a_passing_selftest() {
    assert_eq!(decide(&usable()), REASON_OK);
    for selftest in [SelfTest::Failed, SelfTest::Skipped] {
        let facts = Facts {
            selftest,
            ..usable()
        };
        assert_ne!(decide(&facts), REASON_OK, "{selftest:?} 不能算可用");
    }
}

#[test]
fn passing_selftest_outranks_discouraging_facts() {
    // sysctl 看上去不行，但沙箱确实建起来了：以跑出来的结果为准。
    let facts = Facts {
        apparmor_label: Some(APPARMOR_UNCONFINED.to_string()),
        max_user_namespaces: Some(0),
        unprivileged_userns_clone: Some(0),
        ..usable()
    };
    assert_eq!(decide(&facts), REASON_OK);
}

#[test]
fn missing_landlock_is_reported_first() {
    let facts = Facts {
        landlock_abi: 0,
        bwrap_state: BwrapState::Missing,
        selftest: SelfTest::Skipped,
        ..usable()
    };
    assert_eq!(decide(&facts), REASON_LANDLOCK);
}

#[test]
fn bwrap_problems_are_reported_before_selftest() {
    for (state, reason) in [
        (BwrapState::Missing, REASON_BWRAP_NOT_FOUND),
        (BwrapState::Untrusted, REASON_BWRAP_UNTRUSTED),
    ] {
        let facts = Facts {
            bwrap_state: state,
            // 不可信、找不到时本来就没有版本，不能因此改报「取不到版本」。
            bwrap_version: None,
            bwrap_features: None,
            selftest: SelfTest::Skipped,
            ..usable()
        };
        assert_eq!(decide(&facts), reason);
    }
}

#[test]
fn unknown_bwrap_version_is_its_own_reason() {
    // 取不到版本时 `run` 在建沙箱之前就失败，所以它排在 user namespace 那几种解释前面。
    let unknown = Facts {
        bwrap_version: None,
        bwrap_features: None,
        ..selftest_failed()
    };
    assert_eq!(decide(&unknown), REASON_BWRAP_VERSION);

    let unknown_and_disabled = Facts {
        max_user_namespaces: Some(0),
        apparmor_restrict_userns: Some(1),
        apparmor_label: Some(APPARMOR_UNCONFINED.to_string()),
        ..unknown
    };
    assert_eq!(decide(&unknown_and_disabled), REASON_BWRAP_VERSION);

    // 版本号取到了但看不懂，也是这个原因。
    let unreadable = Facts {
        bwrap_version: Some("next".to_string()),
        bwrap_features: None,
        ..selftest_failed()
    };
    assert_eq!(decide(&unreadable), REASON_BWRAP_VERSION);
}

#[test]
fn userns_disabled_by_sysctl() {
    let no_namespaces = Facts {
        max_user_namespaces: Some(0),
        ..selftest_failed()
    };
    assert_eq!(decide(&no_namespaces), REASON_USERNS_DISABLED);

    let clone_off = Facts {
        unprivileged_userns_clone: Some(0),
        ..selftest_failed()
    };
    assert_eq!(decide(&clone_off), REASON_USERNS_DISABLED);

    // setuid 安装的 bwrap 不受 unprivileged_userns_clone 影响，不能拿它当原因。
    let clone_off_setuid = Facts {
        bwrap_setuid: true,
        ..clone_off
    };
    assert_eq!(decide(&clone_off_setuid), REASON_SELFTEST_FAILED);
}

#[test]
fn apparmor_restriction_without_allowance() {
    for label in [Some(APPARMOR_UNCONFINED.to_string()), None] {
        let facts = Facts {
            apparmor_restrict_userns: Some(1),
            apparmor_label: label,
            ..selftest_failed()
        };
        assert_eq!(decide(&facts), REASON_USERNS_APPARMOR);
    }
}

#[test]
fn apparmor_is_not_blamed_when_it_does_not_apply() {
    // 已被单独放行、限制没开、没有这个 sysctl：三种情况都不是 AppArmor 的问题。
    let cases = [
        (Some(1), Some(ALLOWED_LABEL.to_string())),
        (Some(0), Some(APPARMOR_UNCONFINED.to_string())),
        (None, Some(APPARMOR_UNCONFINED.to_string())),
        (None, None),
    ];
    for (restrict, label) in cases {
        let facts = Facts {
            apparmor_restrict_userns: restrict,
            apparmor_label: label,
            ..selftest_failed()
        };
        assert_eq!(decide(&facts), REASON_SELFTEST_FAILED);
    }
}

#[test]
fn apparmor_is_not_blamed_for_a_setuid_bwrap() {
    // setuid 安装的 bwrap 建 user namespace 时是特权身份，AppArmor 的这条限制管不到它。
    for label in [Some(APPARMOR_UNCONFINED.to_string()), None] {
        let facts = Facts {
            bwrap_setuid: true,
            apparmor_restrict_userns: Some(1),
            apparmor_label: label,
            ..selftest_failed()
        };
        assert_eq!(decide(&facts), REASON_SELFTEST_FAILED);
    }
}

#[test]
fn system_wide_disable_outranks_apparmor() {
    let facts = Facts {
        apparmor_restrict_userns: Some(1),
        apparmor_label: Some(APPARMOR_UNCONFINED.to_string()),
        max_user_namespaces: Some(0),
        ..selftest_failed()
    };
    assert_eq!(decide(&facts), REASON_USERNS_DISABLED);
}

#[test]
fn selftest_needs_landlock_and_trusted_bwrap() {
    assert!(should_selftest(&usable()));
    let no_landlock = Facts {
        landlock_abi: 0,
        ..usable()
    };
    assert!(!should_selftest(&no_landlock));
    for state in [BwrapState::Missing, BwrapState::Untrusted] {
        let facts = Facts {
            bwrap_state: state,
            ..usable()
        };
        assert!(!should_selftest(&facts));
    }
}

#[test]
fn shared_reason_codes_match_run_error_codes() {
    let cases = [
        (
            SbxError::LandlockUnavailable(String::new()),
            REASON_LANDLOCK,
        ),
        (
            SbxError::BwrapNotFound(String::new()),
            REASON_BWRAP_NOT_FOUND,
        ),
        (
            SbxError::BwrapUntrusted(String::new()),
            REASON_BWRAP_UNTRUSTED,
        ),
        (
            SbxError::BwrapVersionUnknown(String::new()),
            REASON_BWRAP_VERSION,
        ),
    ];
    for (err, reason) in cases {
        assert_eq!(err.code(), reason);
    }
}
