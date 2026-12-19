//! 无窗口宿主什么时候改存文件（Linux，12-02「有钥匙串就存钥匙串，没有才存文件」）；
//! 以及会话写不进文件时的原因码。「坐在本机桌面前」的判断（有显示器、不是 SSH 登录）见
//! `host/environment_tests.rs`。

use super::super::availability::Availability;
use super::unsaved_session::{self, classify, INSECURE, NOT_WRITABLE, NO_SPACE, WRITE_FAILED};
use super::{files_wanted, tier, unusable_reason};

#[test]
fn a_usable_keyring_is_always_used() {
    assert!(!files_wanted(true, &Availability::Usable));
    assert!(!files_wanted(false, &Availability::Usable));
}

#[test]
fn a_locked_keyring_is_kept_only_where_someone_can_unlock_it() {
    assert!(
        !files_wanted(true, &Availability::Locked),
        "desktop: unlock prompt"
    );
    assert!(
        files_wanted(false, &Availability::Locked),
        "SSH: nobody can unlock"
    );
}

#[test]
fn no_keyring_at_all_means_files_everywhere() {
    for desktop in [true, false] {
        let no_bus = Availability::NoService("no bus".into());
        assert!(files_wanted(desktop, &no_bus));
        assert!(files_wanted(desktop, &Availability::NoDefaultKeyring));
    }
}

#[test]
fn probe_tiers_have_stable_log_names() {
    assert_eq!(tier(&Availability::Usable), "usable");
    assert_eq!(tier(&Availability::NoService(String::new())), "no_service");
    assert_eq!(tier(&Availability::NoDefaultKeyring), "no_default_keyring");
    assert_eq!(tier(&Availability::Locked), "locked");
}

#[test]
fn every_unusable_state_switches_and_usable_does_not() {
    assert_eq!(unusable_reason(Availability::Usable), None);
    for found in [
        Availability::NoService("no session bus".into()),
        Availability::NoDefaultKeyring,
        Availability::Locked,
    ] {
        assert!(unusable_reason(found.clone()).is_some(), "{found:?}");
    }
}

#[test]
fn save_failures_are_classified_without_their_text() {
    let cases = [
        (
            "Keyring(Couldn't access platform secure storage: CREDENTIAL_FILE_INSECURE: /c)",
            INSECURE,
        ),
        (
            "Platform secure storage failure: No space left on device (os error 28)",
            NO_SPACE,
        ),
        (
            "Couldn't access platform secure storage: Permission denied (os error 13)",
            NOT_WRITABLE,
        ),
        (
            "Platform secure storage failure: Read-only file system (os error 30)",
            NOT_WRITABLE,
        ),
        (
            "Platform secure storage failure: Operation not permitted (os error 1)",
            NOT_WRITABLE,
        ),
        ("keyring call timed out", WRITE_FAILED),
    ];
    for (detail, expected) in cases {
        assert_eq!(classify(detail), expected, "{detail}");
    }
}

#[test]
fn system_keyring_still_rejects_unsaved_sessions() {
    unsaved_session::forget();
    assert!(!unsaved_session::keep(
        "No space left on device (os error 28)"
    ));
    assert_eq!(unsaved_session::reason(), None);
}
