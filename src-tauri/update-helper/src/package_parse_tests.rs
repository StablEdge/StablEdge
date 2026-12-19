use super::*;
use crate::constants_cmd::MAGIC_PROBE_BYTES;

fn deb(version: &str) -> PkgId {
    PkgId::Deb(version.to_owned())
}

fn rpm(version: &str, release: &str) -> PkgId {
    PkgId::Rpm {
        version: version.to_owned(),
        release: release.to_owned(),
    }
}

// ---- 文件头 ----

#[test]
fn deb_and_rpm_headers_are_recognised() {
    assert_eq!(
        detect_kind(b"!<arch>\ndebian-binary   "),
        Some(PkgKind::Deb)
    );
    assert_eq!(
        detect_kind(&[0xED, 0xAB, 0xEE, 0xDB, 0x03, 0x00]),
        Some(PkgKind::Rpm)
    );
    // 只有文件头、后面什么都没有，也认。
    assert_eq!(detect_kind(DEB_MAGIC), Some(PkgKind::Deb));
    assert_eq!(detect_kind(RPM_MAGIC), Some(PkgKind::Rpm));
}

#[test]
fn other_headers_are_not_recognised() {
    let cases: [&[u8]; 9] = [
        b"",
        b"!<arch>",
        b"!<arch>\r\n",
        b" !<arch>\n",
        &[0xED, 0xAB, 0xEE],
        &[0xED, 0xAB, 0xEE, 0xDC],
        // Windows 安装包、zip、ELF：同一把密钥也签别的东西。
        b"MZ\x90\x00\x03\x00\x00\x00",
        b"PK\x03\x04\x14\x00\x00\x00",
        b"\x7FELF\x02\x01\x01\x00",
    ];
    for head in cases {
        assert_eq!(detect_kind(head), None, "{head:?}");
    }
}

#[test]
fn probe_length_covers_both_headers() {
    let probe = usize::try_from(MAGIC_PROBE_BYTES).expect("探测长度应当放得进 usize");
    assert!(probe >= DEB_MAGIC.len());
    assert!(probe >= RPM_MAGIC.len());
}

// ---- 已装的 ----

#[test]
fn dpkg_query_output_splits_into_status_and_version() {
    assert_eq!(
        parse_deb_installed(b"install ok installed\t0.4.5-2"),
        Some(("install ok installed".to_owned(), deb("0.4.5-2")))
    );
    // 没装过但配置还在：版本是空的，照原样交回去，由后面的状态和版本校验拒绝。
    assert_eq!(
        parse_deb_installed(b"deinstall ok config-files\t"),
        Some(("deinstall ok config-files".to_owned(), deb("")))
    );
}

#[test]
fn dpkg_query_output_without_a_tab_or_not_utf8_is_unrecognised() {
    assert_eq!(parse_deb_installed(b""), None);
    assert_eq!(parse_deb_installed(b"install ok installed 0.4.5-2"), None);
    assert_eq!(parse_deb_installed(&[0xFF, b'\t', b'1']), None);
}

#[test]
fn dpkg_query_output_keeps_whatever_follows_the_first_tab() {
    // 多出来的制表符、换行留在版本里，version.rs 见到空白会拒。
    assert_eq!(
        parse_deb_installed(b"install ok installed\t0.4.5-2\n"),
        Some(("install ok installed".to_owned(), deb("0.4.5-2\n")))
    );
    assert_eq!(
        parse_deb_installed(b"a\tb\tc"),
        Some(("a".to_owned(), deb("b\tc")))
    );
}

#[test]
fn rpm_query_output_with_exactly_one_line_is_recognised() {
    assert_eq!(parse_rpm_installed(b"0.4.5\t2\n"), Some(rpm("0.4.5", "2")));
    assert_eq!(parse_rpm_installed(b"0.4.5\t2"), Some(rpm("0.4.5", "2")));
    assert_eq!(
        parse_rpm_installed(b"0.4.5\t2.fc44\n"),
        Some(rpm("0.4.5", "2.fc44"))
    );
}

#[test]
fn rpm_query_output_with_two_versions_or_garbage_is_unrecognised() {
    // 上次装到一半时会查出两个版本。
    assert_eq!(parse_rpm_installed(b"0.4.5\t1\n0.4.5\t2\n"), None);
    assert_eq!(parse_rpm_installed(b""), None);
    assert_eq!(parse_rpm_installed(b"\n"), None);
    assert_eq!(
        parse_rpm_installed(b"package stabledge is not installed\n"),
        None
    );
    assert_eq!(parse_rpm_installed(b"0.4.5\t2\n\n"), None);
}

// ---- 包里写的：deb ----

const DEB_FIELDS: &str =
    "Package: stabledge\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1024\n";

#[test]
fn deb_fields_are_read_in_any_order() {
    let expected = CandidateFields {
        name: "stabledge".to_owned(),
        arch: "amd64".to_owned(),
        epoch: None,
        id: deb("0.4.5-2"),
        installed_bytes: 1024 * 1024,
    };
    assert_eq!(
        parse_deb_fields(DEB_FIELDS.as_bytes()),
        Some(expected.clone())
    );
    let reordered =
        "Installed-Size: 1024\nArchitecture: amd64\nPackage: stabledge\nVersion: 0.4.5-2\n";
    assert_eq!(parse_deb_fields(reordered.as_bytes()), Some(expected));
}

#[test]
fn deb_fields_missing_duplicated_or_extra_are_unrecognised() {
    let cases = [
        "",
        "\n",
        "Package: stabledge\nVersion: 0.4.5-2\nArchitecture: amd64\n",
        "Package: stabledge\nVersion: 0.4.5-2\nInstalled-Size: 1024\n",
        "Package: stabledge\nPackage: other\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1024\n",
        "Package: stabledge\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1024\nDepends: x\n",
        "Package: stabledge\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1024\n\n",
        "Package: stabledge\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1024\n continued\n",
        "Package:stabledge\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1024\n",
        "package: stabledge\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: 1024\n",
    ];
    for text in cases {
        assert_eq!(parse_deb_fields(text.as_bytes()), None, "{text:?}");
    }
}

#[test]
fn deb_installed_size_must_be_plain_digits() {
    for size in [
        "",
        "-1",
        "+1",
        "1 ",
        " 1",
        "1k",
        "1.5",
        "0x10",
        "１",
        "1234567890123456",
    ] {
        let text = format!(
            "Package: stabledge\nVersion: 0.4.5-2\nArchitecture: amd64\nInstalled-Size: {size}\n"
        );
        assert_eq!(parse_deb_fields(text.as_bytes()), None, "{size:?}");
    }
}

#[test]
fn deb_values_are_kept_verbatim_for_later_checks() {
    // 这里不判断包名、版本对不对，原样交给 package.rs；回车不会被悄悄去掉。
    let text = "Package: other\nVersion: 1:0.4.5-2\r\nArchitecture: arm64\nInstalled-Size: 0\n";
    let fields = parse_deb_fields(text.as_bytes()).expect("格式本身是对的");
    assert_eq!(fields.name, "other");
    assert_eq!(fields.id, deb("1:0.4.5-2\r"));
    assert_eq!(fields.arch, "arm64");
    assert_eq!(fields.installed_bytes, 0);
}

// ---- 包里写的：rpm ----

#[test]
fn rpm_fields_are_read_from_one_tab_separated_line() {
    let expected = CandidateFields {
        name: "stabledge".to_owned(),
        arch: "x86_64".to_owned(),
        epoch: Some("0".to_owned()),
        id: rpm("0.4.5", "2"),
        installed_bytes: 1_048_576,
    };
    assert_eq!(
        parse_rpm_fields(b"stabledge\t0\t0.4.5\t2\tx86_64\t1048576\n"),
        Some(expected)
    );
}

#[test]
fn rpm_fields_with_wrong_count_extra_lines_or_bad_size_are_unrecognised() {
    let cases: [&[u8]; 8] = [
        b"",
        b"stabledge\t0\t0.4.5\t2\tx86_64\n",
        b"stabledge\t0\t0.4.5\t2\tx86_64\t1048576\textra\n",
        b"stabledge\t0\t0.4.5\t2\tx86_64\t1048576\nstabledge\t0\t0.4.5\t3\tx86_64\t1048576\n",
        b"warning: NOKEY\nstabledge\t0\t0.4.5\t2\tx86_64\t1048576\n",
        b"stabledge\t0\t0.4.5\t2\tx86_64\t(none)\n",
        b"stabledge\t0\t0.4.5\t2\tx86_64\t-1\n",
        b"stabledge 0 0.4.5 2 x86_64 1048576\n",
    ];
    for stdout in cases {
        assert_eq!(
            parse_rpm_fields(stdout),
            None,
            "{:?}",
            String::from_utf8_lossy(stdout)
        );
    }
}

#[test]
fn rpm_epoch_is_kept_verbatim_for_later_checks() {
    let fields =
        parse_rpm_fields(b"stabledge\t(none)\t0.4.5\t2\tx86_64\t1\n").expect("格式本身是对的");
    assert_eq!(fields.epoch.as_deref(), Some("(none)"));
}
