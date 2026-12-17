use std::os::unix::ffi::OsStringExt;

use super::*;

const PACKAGE: &str = "/home/u/.cache/app/updates/stabledge.deb";
const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQ+/abc==";

fn os(items: &[&str]) -> Vec<OsString> {
    items.iter().map(OsString::from).collect()
}

fn parse_strs(items: &[&str]) -> Result<InstallArgs, Failure> {
    parse(os(items))
}

fn assert_rejected(items: &[&str]) {
    let failure = parse_strs(items).expect_err("应当被拒绝");
    assert_eq!(failure.outcome, Outcome::BadRequest, "{items:?}");
    assert!(!failure.reason.is_empty());
}

#[test]
fn accepts_the_one_supported_form() {
    let parsed = parse_strs(&["install", "--package", PACKAGE, "--signature", SIGNATURE])
        .expect("标准写法应当通过");
    assert_eq!(parsed.package, PathBuf::from(PACKAGE));
    assert_eq!(parsed.signature, SIGNATURE);
}

#[test]
fn accepts_either_order() {
    let parsed = parse_strs(&["install", "--signature", SIGNATURE, "--package", PACKAGE])
        .expect("两个参数的先后不限");
    assert_eq!(parsed.package, PathBuf::from(PACKAGE));
    assert_eq!(parsed.signature, SIGNATURE);
}

#[test]
fn rejects_missing_or_unknown_subcommand() {
    assert_rejected(&[]);
    assert_rejected(&["--package", PACKAGE, "--signature", SIGNATURE]);
    assert_rejected(&["Install", "--package", PACKAGE, "--signature", SIGNATURE]);
    assert_rejected(&["remove", "--package", PACKAGE, "--signature", SIGNATURE]);
    assert_rejected(&["--version"]);
    assert_rejected(&["--help"]);
    assert_rejected(&["install"]);
}

#[test]
fn rejects_missing_duplicated_or_extra_arguments() {
    assert_rejected(&["install", "--package", PACKAGE]);
    assert_rejected(&["install", "--signature", SIGNATURE]);
    assert_rejected(&["install", "--package", PACKAGE, "--signature"]);
    assert_rejected(&["install", "--package"]);
    assert_rejected(&[
        "install",
        "--package",
        PACKAGE,
        "--package",
        PACKAGE,
        "--signature",
        SIGNATURE,
    ]);
    assert_rejected(&[
        "install",
        "--package",
        PACKAGE,
        "--signature",
        SIGNATURE,
        "--signature",
        SIGNATURE,
    ]);
    assert_rejected(&[
        "install",
        "--package",
        PACKAGE,
        "--signature",
        SIGNATURE,
        "extra",
    ]);
    assert_rejected(&[
        "install",
        "extra",
        "--package",
        PACKAGE,
        "--signature",
        SIGNATURE,
    ]);
}

#[test]
fn rejects_options_meant_for_the_package_manager() {
    for injected in [
        "--allow-downgrades",
        "--nogpgcheck",
        "-o",
        "-y",
        "--url",
        "--",
        "--package=/tmp/x.deb",
        "--signature=abcd",
        "--Package",
        "-package",
    ] {
        assert_rejected(&[
            "install",
            "--package",
            PACKAGE,
            "--signature",
            SIGNATURE,
            injected,
        ]);
        assert_rejected(&[
            "install",
            injected,
            "--package",
            PACKAGE,
            "--signature",
            SIGNATURE,
        ]);
    }
    assert_rejected(&["install", "--package=/tmp/x.deb", "--signature", SIGNATURE]);
}

#[test]
fn package_must_be_an_absolute_path() {
    for package in [
        "",
        "stabledge.deb",
        "./stabledge.deb",
        "../stabledge.deb",
        "~/stabledge.deb",
        "https://example.invalid/stabledge.deb",
        "file:///tmp/stabledge.deb",
        "--signature",
        "-/tmp/x.deb",
        " /tmp/x.deb",
    ] {
        assert_rejected(&["install", "--package", package, "--signature", SIGNATURE]);
    }
}

#[test]
fn package_length_is_limited() {
    let at_limit = format!("/{}", "a".repeat(MAX_PATH_BYTES - 1));
    assert!(parse_strs(&["install", "--package", &at_limit, "--signature", SIGNATURE]).is_ok());
    let over_limit = format!("/{}", "a".repeat(MAX_PATH_BYTES));
    assert_rejected(&[
        "install",
        "--package",
        &over_limit,
        "--signature",
        SIGNATURE,
    ]);
}

#[test]
fn package_may_contain_spaces_and_non_utf8_bytes_but_not_nul() {
    // 路径是不是合法文字不归这里管，照原样交给打开那一步。
    let spaced = "/home/u/my dir/包.deb";
    let parsed = parse_strs(&["install", "--package", spaced, "--signature", SIGNATURE])
        .expect("带空格和中文的路径可以");
    assert_eq!(parsed.package, PathBuf::from(spaced));

    let non_utf8 = OsString::from_vec(b"/tmp/\xff\xfe.deb".to_vec());
    let parsed = parse(vec![
        OsString::from("install"),
        OsString::from("--package"),
        non_utf8.clone(),
        OsString::from("--signature"),
        OsString::from(SIGNATURE),
    ])
    .expect("不是 UTF-8 的路径可以");
    assert_eq!(parsed.package, PathBuf::from(non_utf8));

    let with_nul = OsString::from_vec(b"/tmp/a\0b.deb".to_vec());
    let failure = parse(vec![
        OsString::from("install"),
        OsString::from("--package"),
        with_nul,
        OsString::from("--signature"),
        OsString::from(SIGNATURE),
    ])
    .expect_err("带 NUL 的路径应当被拒绝");
    assert_eq!(failure.outcome, Outcome::BadRequest);
}

#[test]
fn signature_must_be_base64_characters_only() {
    for signature in [
        "",
        "abc def",
        "abc\ndef",
        "abc-def",
        "abc_def",
        "abc.def",
        "abc,def",
        "abc\"def",
        "abc;def",
        "$(id)",
        "--package",
        "签名",
        " abcd",
        "abcd ",
    ] {
        assert_rejected(&["install", "--package", PACKAGE, "--signature", signature]);
    }
    let non_utf8 = OsString::from_vec(b"abc\xffdef".to_vec());
    let failure = parse(vec![
        OsString::from("install"),
        OsString::from("--package"),
        OsString::from(PACKAGE),
        OsString::from("--signature"),
        non_utf8,
    ])
    .expect_err("不是 UTF-8 的签名应当被拒绝");
    assert_eq!(failure.outcome, Outcome::BadRequest);
}

#[test]
fn signature_length_is_limited() {
    let at_limit = "A".repeat(MAX_SIGNATURE_BYTES);
    let parsed = parse_strs(&["install", "--package", PACKAGE, "--signature", &at_limit])
        .expect("正好到上限可以");
    assert_eq!(parsed.signature.len(), MAX_SIGNATURE_BYTES);
    let over_limit = "A".repeat(MAX_SIGNATURE_BYTES + 1);
    assert_rejected(&["install", "--package", PACKAGE, "--signature", &over_limit]);
}
