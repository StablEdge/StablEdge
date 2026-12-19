use super::*;

#[test]
fn bwrap_version_is_extracted() {
    let cases: [(&[u8], &str); 3] = [
        (b"bubblewrap 0.9.0\n", "0.9.0"),
        (b"bubblewrap 0.6.1", "0.6.1"),
        (b"bubblewrap 0.11.0-2+b1\nextra\n", "0.11.0-2+b1"),
    ];
    for (stdout, expected) in cases {
        assert_eq!(parse_bwrap_version(stdout).as_deref(), Some(expected));
    }
}

#[test]
fn malformed_bwrap_version_reads_as_none() {
    let too_long = format!("bubblewrap {}\n", "1".repeat(VERSION_MAX_CHARS + 1));
    let cases: [&[u8]; 6] = [
        b"",
        b"bubblewrap \n",
        b"bwrap 0.9.0\n",
        b"bubblewrap 0.9.0 (patched)\n",
        b"\nbubblewrap 0.9.0\n",
        too_long.as_bytes(),
    ];
    for stdout in cases {
        assert_eq!(parse_bwrap_version(stdout), None, "{stdout:?}");
    }
}

#[test]
fn version_numbers_are_split() {
    let cases = [
        ("0.9.0", (0, 9, 0)),
        ("0.6.1", (0, 6, 1)),
        ("0.11.0-2+b1", (0, 11, 0)),
        ("0.8", (0, 8, 0)),
        ("1.0.0~rc1", (1, 0, 0)),
        ("0.10.0.1", (0, 10, 0)),
    ];
    for (text, expected) in cases {
        assert_eq!(numeric_version(text), Some(expected), "{text}");
    }
}

#[test]
fn unreadable_version_numbers_are_rejected() {
    for text in ["", "0", "abc", "v0.9.0", "0.x.1", ".9.0", "0..1", "0.9.rc1"] {
        assert_eq!(numeric_version(text), None, "{text:?}");
        assert_eq!(features_for(text, false), None, "{text:?}");
    }
}

#[test]
fn features_follow_the_version() {
    let none = BwrapFeatures::BASELINE;
    let with_disable_userns = BwrapFeatures {
        disable_userns: true,
    };
    let cases = [
        // Ubuntu 22.04 自带的版本：没有 --disable-userns。
        ("0.6.1", none),
        ("0.6.3", none),
        ("0.7.0", none),
        ("0.7.9", none),
        ("0.8.0", with_disable_userns),
        ("0.9.0", with_disable_userns),
        // 次版本号要按数字比，不能按字符串比。
        ("0.10.0", with_disable_userns),
        ("0.11.0-2+b1", with_disable_userns),
        ("1.0.0", with_disable_userns),
    ];
    for (version, expected) in cases {
        assert_eq!(features_for(version, false), Some(expected), "{version}");
    }
}

#[test]
fn setuid_bwrap_gets_no_newer_option() {
    for version in ["0.6.1", "0.7.0", "0.8.0", "0.11.0"] {
        assert_eq!(
            features_for(version, true),
            Some(BwrapFeatures::BASELINE),
            "{version}"
        );
    }
}

#[test]
fn detect_fails_when_the_version_cannot_be_read() {
    // 不存在的程序：`--version` 执行不了。
    let err = detect("/nonexistent/stabledge-sbx-test-bwrap", false).expect_err("应失败");
    assert_eq!(err.code(), "SBX_BWRAP_VERSION_UNKNOWN");
    // 能执行、但输出不是 bubblewrap 的版本行。
    let err = detect("/bin/true", false).expect_err("应失败");
    assert_eq!(err.code(), "SBX_BWRAP_VERSION_UNKNOWN");
    assert!(err.message().contains("/bin/true"), "{}", err.message());
}
