use super::*;

const BWRAP: &str = "/usr/bin/bwrap";

fn assert_untrusted(result: Result<(), SbxError>) {
    match result {
        Err(err @ SbxError::BwrapUntrusted(_)) => {
            assert_eq!(err.code(), "SBX_BWRAP_UNTRUSTED");
            assert_eq!(err.exit_code(), 125);
        }
        other => panic!("期望 BwrapUntrusted，实际 {other:?}"),
    }
}

#[test]
fn candidates_are_fixed() {
    assert_eq!(BWRAP_CANDIDATES, ["/usr/bin/bwrap"]);
}

#[test]
fn trusted_bwrap_passes() {
    // 普通文件 0755、root 所有：Ubuntu / Debian 的默认安装。
    assert!(check_bwrap_trust(BWRAP, true, 0, 0o100_755).is_ok());
    // setuid 安装（部分发行版）同样可信：只看属主和写权限。
    assert!(check_bwrap_trust(BWRAP, true, 0, 0o104_755).is_ok());
    assert!(check_bwrap_trust(BWRAP, true, 0, 0o100_700).is_ok());
}

#[test]
fn setuid_bit_is_read_from_the_mode() {
    assert!(is_setuid(0o104_755));
    assert!(is_setuid(0o104_711));
    // setgid、sticky 不算。
    for mode in [0o100_755, 0o102_755, 0o101_755, 0] {
        assert!(!is_setuid(mode), "{mode:o}");
    }
}

#[test]
fn non_regular_file_is_untrusted() {
    assert_untrusted(check_bwrap_trust(BWRAP, false, 0, 0o040_755));
}

#[test]
fn non_root_owner_is_untrusted() {
    assert_untrusted(check_bwrap_trust(BWRAP, true, 1000, 0o100_755));
}

#[test]
fn group_or_other_writable_is_untrusted() {
    assert_untrusted(check_bwrap_trust(BWRAP, true, 0, 0o100_775));
    assert_untrusted(check_bwrap_trust(BWRAP, true, 0, 0o100_757));
    assert_untrusted(check_bwrap_trust(BWRAP, true, 0, 0o100_777));
}

#[test]
fn new_error_codes_exit_125() {
    let cases = [
        (
            SbxError::BwrapNotFound(String::new()),
            "SBX_BWRAP_NOT_FOUND",
        ),
        (
            SbxError::BwrapUntrusted(String::new()),
            "SBX_BWRAP_UNTRUSTED",
        ),
        (
            SbxError::BwrapExecFailed(String::new()),
            "SBX_BWRAP_EXEC_FAILED",
        ),
        (
            SbxError::SelfPathFailed(String::new()),
            "SBX_SELF_PATH_FAILED",
        ),
        (
            SbxError::SignalResetFailed(String::new()),
            "SBX_SIGNAL_RESET_FAILED",
        ),
        (
            SbxError::BwrapVersionUnknown(String::new()),
            "SBX_BWRAP_VERSION_UNKNOWN",
        ),
        (
            SbxError::ShmDirInvalid(String::new()),
            "SBX_SHM_DIR_INVALID",
        ),
    ];
    for (err, code) in cases {
        assert_eq!(err.code(), code);
        assert_eq!(err.exit_code(), 125);
    }
}
