use std::ffi::OsString;
use std::os::unix::ffi::OsStringExt;

use super::*;

const SOME_USER: u32 = 1000;

fn identify_text(euid: u32, pkexec_uid: &str) -> Result<Caller, Failure> {
    identify(euid, Some(OsStr::new(pkexec_uid)))
}

fn assert_rejected(result: Result<Caller, Failure>) {
    let failure = result.expect_err("应当被拒绝");
    assert_eq!(failure.outcome, Outcome::BadRequest);
    assert!(!failure.reason.is_empty());
}

#[test]
fn root_with_a_decimal_pkexec_uid_is_accepted() {
    assert_eq!(
        identify_text(ROOT_UID, "1000"),
        Ok(Caller { uid: SOME_USER })
    );
    // root 自己经 pkexec 调也可以，这时只收 root 的文件。
    assert_eq!(identify_text(ROOT_UID, "0"), Ok(Caller { uid: ROOT_UID }));
    assert_eq!(
        identify_text(ROOT_UID, "4294967295"),
        Ok(Caller { uid: u32::MAX })
    );
}

#[test]
fn running_without_root_is_rejected_even_with_a_valid_pkexec_uid() {
    assert_rejected(identify_text(SOME_USER, "1000"));
}

#[test]
fn missing_pkexec_uid_is_rejected() {
    // 用 sudo 直接调就是这种情况。
    assert_rejected(identify(ROOT_UID, None));
}

#[test]
fn pkexec_uid_must_be_plain_ascii_digits() {
    for text in [
        "",
        " 1000",
        "1000 ",
        "1000\n",
        "+1000",
        "-1",
        "0x3e8",
        "1e3",
        "1000.0",
        "abc",
        "１０００",
    ] {
        assert_rejected(identify_text(ROOT_UID, text));
    }
}

#[test]
fn pkexec_uid_out_of_range_is_rejected() {
    assert_rejected(identify_text(ROOT_UID, "4294967296"));
    assert_rejected(identify_text(ROOT_UID, "99999999999"));
}

#[test]
fn pkexec_uid_that_is_not_utf8_is_rejected() {
    let raw = OsString::from_vec(vec![b'1', 0xFF, b'0']);
    assert_rejected(identify(ROOT_UID, Some(raw.as_os_str())));
}

#[test]
fn effective_uid_matches_the_owner_of_a_file_we_create() {
    use std::os::unix::fs::MetadataExt;

    let dir = crate::test_support::TempDir::new();
    let meta = std::fs::metadata(dir.path()).expect("查不了刚建的目录");
    assert_eq!(meta.uid(), effective_uid());
}
