use serde_json::json;

use super::*;

/// 公开协议文档；版本行由 `scripts/gen-bridge-protocol-doc.mjs` 生成，格式固定。
const PUBLIC_DOC: &str = include_str!("../../../docs/桥协议.md");
const DOC_VERSION_PREFIX: &str = "- 当前协议版本（protocol_version）：`";
const DOC_MIN_VERSION_PREFIX: &str = "- 最低客户端协议版本（min_client_protocol_version）：`";
const DOC_VALUE_END: char = '`';

fn v(raw: &str) -> Version {
    parse(raw).expect("valid semver")
}

/// 文档里以 `prefix` 开头那一行反引号里的值。
fn doc_value(prefix: &str) -> Option<&'static str> {
    PUBLIC_DOC.lines().find_map(|line| {
        let rest = line.trim_end().strip_prefix(prefix)?;
        rest.split(DOC_VALUE_END).next()
    })
}

#[test]
fn host_constants_are_valid_semver_and_min_not_above_current() {
    let host = v(PROTOCOL_VERSION);
    let min = v(MIN_CLIENT_PROTOCOL_VERSION);
    assert!(min <= host);
    assert_eq!(compat(&host, &host, &min), Compat::Compatible);
}

#[test]
fn only_major_versions_decide_compatibility() {
    let (host, min) = (v("1.4.2"), v("1.0.0"));
    assert_eq!(compat(&v("1.0.0"), &host, &min), Compat::Compatible);
    assert_eq!(compat(&v("1.9.0"), &host, &min), Compat::Compatible);
    assert_eq!(compat(&v("0.9.9"), &host, &min), Compat::TooOld);
    assert_eq!(compat(&v("2.0.0"), &host, &min), Compat::TooNew);
    let (host, min) = (v("3.1.0"), v("2.0.0"));
    assert_eq!(compat(&v("1.7.0"), &host, &min), Compat::TooOld);
    assert_eq!(compat(&v("2.5.0"), &host, &min), Compat::Compatible);
    assert_eq!(compat(&v("4.0.0-beta.1"), &host, &min), Compat::TooNew);
}

#[test]
fn version_strings_must_be_full_semver() {
    assert!(parse(" 1.2.3 ").is_some());
    assert!(parse("1.2.3-rc.1+build.5").is_some());
    for bad in ["", "1", "1.2", "v1.2.3", "1.2.x", "一.二.三"] {
        assert!(parse(bad).is_none(), "{bad} should be rejected");
    }
}

#[test]
fn missing_version_is_treated_as_1x() {
    assert!(negotiate(&json!({"token": "t"})).is_ok());
    assert!(negotiate(&json!({CLIENT_VERSION_PARAM: null})).is_ok());
    assert!(negotiate(&json!({CLIENT_VERSION_PARAM: PROTOCOL_VERSION})).is_ok());
}

#[test]
fn unparsable_version_is_bad_request() {
    for bad in [json!("abc"), json!(""), json!(1), json!({"major": 1})] {
        let error = negotiate(&json!({ CLIENT_VERSION_PARAM: bad })).unwrap_err();
        assert_eq!(error.code, codes::BAD_REQUEST);
    }
}

#[test]
fn incompatible_versions_carry_both_host_versions() {
    let old = negotiate(&json!({CLIENT_VERSION_PARAM: "0.1.0"})).unwrap_err();
    assert_eq!(old.code, codes::PROTOCOL_TOO_OLD);
    let new = negotiate(&json!({CLIENT_VERSION_PARAM: "99.0.0"})).unwrap_err();
    assert_eq!(new.code, codes::PROTOCOL_TOO_NEW);
    for error in [old, new] {
        assert_eq!(error.detail.extra[PROTOCOL_VERSION_FIELD], PROTOCOL_VERSION);
        assert_eq!(
            error.detail.extra[MIN_CLIENT_VERSION_FIELD],
            MIN_CLIENT_PROTOCOL_VERSION
        );
        assert!(error.message.contains(PROTOCOL_VERSION));
    }
}

#[test]
fn public_doc_states_the_current_versions() {
    assert_eq!(
        doc_value(DOC_VERSION_PREFIX),
        Some(PROTOCOL_VERSION),
        "docs/桥协议.md 的当前协议版本与 PROTOCOL_VERSION 不一致：运行 node scripts/gen-bridge-protocol-doc.mjs"
    );
    assert_eq!(
        doc_value(DOC_MIN_VERSION_PREFIX),
        Some(MIN_CLIENT_PROTOCOL_VERSION),
        "docs/桥协议.md 的最低客户端协议版本与 MIN_CLIENT_PROTOCOL_VERSION 不一致"
    );
}

#[test]
fn client_info_is_optional_cleaned_and_clipped() {
    assert_eq!(client_info(&json!({})), None);
    assert_eq!(client_info(&json!({ CLIENT_INFO_PARAM: "shell" })), None);
    let info = client_info(&json!({ CLIENT_INFO_PARAM: { "name": " my\nshell ", "version": 3 } }));
    assert_eq!(info, Some(("myshell".to_owned(), String::new())));
    // 64 字节截在字符边界上：每个汉字 3 字节，30 个是 90 字节，截到 21 个（63 字节）。
    let long = "壳".repeat(30);
    let (name, _) = client_info(&json!({ CLIENT_INFO_PARAM: { "name": long } })).unwrap();
    assert_eq!(name, "壳".repeat(21));
    assert!(name.len() <= CLIENT_INFO_MAX_BYTES);
}
