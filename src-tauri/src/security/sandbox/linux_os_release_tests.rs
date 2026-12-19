use std::fs;

use super::{
    classify, parse_os_release, read_small_text, OsRelease, SandboxSystemSupport, VERIFIED_SYSTEMS,
};

/// Ubuntu 24.04 的 `/etc/os-release` 里和判断有关的几行（照实机内容的写法）。
const UBUNTU_2404: &str = "PRETTY_NAME=\"Ubuntu 24.04.2 LTS\"\nNAME=\"Ubuntu\"\n\
    VERSION_ID=\"24.04\"\nVERSION=\"24.04.2 LTS (Noble Numbat)\"\nID=ubuntu\nID_LIKE=debian\n";
/// Fedora 44 Cloud 版的 `/etc/os-release` 里和判断有关的几行（`VERSION_ID` 不带引号）。
const FEDORA_44: &str = "NAME=\"Fedora Linux\"\nVERSION=\"44 (Cloud Edition)\"\nID=fedora\n\
    VERSION_ID=44\nPRETTY_NAME=\"Fedora Linux 44 (Cloud Edition)\"\n";
/// 名单应有的全部内容，和 docs/Linux沙箱已验证系统.md 第 3 节「在名单里」为「是」的行一一对应。
const EXPECTED_VERIFIED: [(&str, &str); 2] = [("ubuntu", "24.04"), ("fedora", "44")];
const SMALL_LIMIT: u64 = 8;

#[test]
fn reads_id_and_version_with_and_without_quotes() {
    assert_eq!(
        parse_os_release(UBUNTU_2404),
        OsRelease {
            id: Some("ubuntu"),
            version_id: Some("24.04"),
        }
    );
    assert_eq!(
        parse_os_release("ID='fedora'\nVERSION_ID=44\n"),
        OsRelease {
            id: Some("fedora"),
            version_id: Some("44"),
        }
    );
}

#[test]
fn skips_comments_blank_lines_and_other_keys() {
    let text = "# ID=ubuntu\n\nID_LIKE=ubuntu\nVERSION_ID_EXTRA=24.04\nno separator here\n";
    assert_eq!(parse_os_release(text), OsRelease::default());
}

#[test]
fn later_assignment_wins() {
    let parsed = parse_os_release("ID=debian\nID=ubuntu\n");
    assert_eq!(parsed.id, Some("ubuntu"));
}

#[test]
fn listed_system_is_verified() {
    assert_eq!(classify(Some(UBUNTU_2404)), SandboxSystemSupport::Verified);
    assert_eq!(classify(Some(FEDORA_44)), SandboxSystemSupport::Verified);
}

/// 名单多一个、少一个、改一个都要先改这里：进名单是对用户的承诺，要有测试证据（见模块文档的两个条件）。
#[test]
fn verified_list_is_exactly_the_documented_one() {
    let listed: Vec<(&str, &str)> = VERIFIED_SYSTEMS
        .iter()
        .map(|system| (system.id, system.version_id))
        .collect();
    assert_eq!(listed, EXPECTED_VERIFIED);
}

/// 承诺支持但不写「已验证」的系统不进名单，不管安全测试跑没跑、过没过。
#[test]
fn supported_systems_outside_the_list_are_unverified() {
    for text in [
        "ID=fedora\nVERSION_ID=43\n",
        "ID=fedora\nVERSION_ID=45\n",
        "ID=debian\nVERSION_ID=\"12\"\n",
        "ID=debian\nVERSION_ID=\"13\"\n",
    ] {
        assert_eq!(
            classify(Some(text)),
            SandboxSystemSupport::Unverified,
            "{text}"
        );
    }
}

#[test]
fn other_version_of_a_listed_distribution_is_unverified() {
    let text = "ID=ubuntu\nVERSION_ID=\"22.04\"\n";
    assert_eq!(classify(Some(text)), SandboxSystemSupport::Unverified);
}

#[test]
fn derivative_that_only_names_the_parent_in_id_like_is_unverified() {
    let text = "ID=linuxmint\nID_LIKE=\"ubuntu debian\"\nVERSION_ID=\"24.04\"\n";
    assert_eq!(classify(Some(text)), SandboxSystemSupport::Unverified);
}

#[test]
fn missing_or_incomplete_os_release_is_unverified() {
    assert_eq!(classify(None), SandboxSystemSupport::Unverified);
    assert_eq!(classify(Some("")), SandboxSystemSupport::Unverified);
    assert_eq!(
        classify(Some("ID=ubuntu\n")),
        SandboxSystemSupport::Unverified
    );
    assert_eq!(
        classify(Some("VERSION_ID=24.04\n")),
        SandboxSystemSupport::Unverified
    );
}

#[test]
fn small_text_reader_enforces_the_limit() {
    let dir = tempfile::tempdir().expect("tempdir");
    let at_limit = dir.path().join("at-limit");
    let over_limit = dir.path().join("over-limit");
    fs::write(&at_limit, "12345678").expect("write");
    fs::write(&over_limit, "123456789").expect("write");

    let read = read_small_text(&at_limit, SMALL_LIMIT);
    assert_eq!(read.as_deref(), Some("12345678"));
    assert_eq!(read_small_text(&over_limit, SMALL_LIMIT), None);
    assert_eq!(
        read_small_text(&dir.path().join("absent"), SMALL_LIMIT),
        None
    );
}

#[test]
fn small_text_reader_rejects_non_utf8() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("binary");
    fs::write(&path, [0xff_u8, 0xfe]).expect("write");
    assert_eq!(read_small_text(&path, SMALL_LIMIT), None);
}
