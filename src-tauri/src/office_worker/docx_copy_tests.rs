//! 受保护 docx：副本命名 / 后缀校验 / 请求契约，以及 inspect 结果里 protection 字段的 serde 契约。

use std::path::Path;

use super::{copy_candidate, valid_suffix, OfficeDocxUnprotectedCopyRequest};
use crate::office_worker::types::DocxInspectResult;

/// docx.inspect 输出里必有的页面字段（取值无关，只为能解析）。
const PAGE: &str = r#""page":{"widthTwips":11906,"heightTwips":16838,
  "margin":{"topTwips":1440,"rightTwips":1800,"bottomTwips":1440,"leftTwips":1800}},
  "images":[],"twipsPerInch":1440"#;

fn parse(json: &str) -> DocxInspectResult {
    serde_json::from_str(json).expect("worker JSON 应能解析为 DocxInspectResult")
}

#[test]
fn protection_parses_and_is_omitted_when_absent() {
    let protected = parse(&format!(
        r#"{{{PAGE},"blocks":[],"protection":{{"edit":"trackedChanges"}}}}"#
    ));
    let edit = protected.protection.as_ref().map(|p| p.edit.as_str());
    assert_eq!(edit, Some("trackedChanges"));
    let value = serde_json::to_value(&protected).unwrap();
    assert_eq!(value["protection"]["edit"], "trackedChanges");

    let plain = parse(&format!(r#"{{{PAGE},"blocks":[]}}"#));
    assert!(plain.protection.is_none());
    let value = serde_json::to_value(&plain).unwrap();
    assert!(
        value.get("protection").is_none(),
        "没有保护时不应序列化 protection"
    );
}

#[test]
fn candidate_names_follow_suffix_then_number() {
    let source = Path::new("C:/w/合同.docx");
    assert_eq!(
        copy_candidate(source, "（副本）", 1).unwrap(),
        Path::new("C:/w/合同（副本）.docx")
    );
    assert_eq!(
        copy_candidate(source, "（副本）", 2).unwrap(),
        Path::new("C:/w/合同（副本） (2).docx")
    );
    assert_eq!(
        copy_candidate(Path::new("C:/w/a.b.DOCX"), " (Copy)", 1).unwrap(),
        Path::new("C:/w/a.b (Copy).docx")
    );
}

#[test]
fn suffix_must_be_plain_text() {
    assert!(valid_suffix("（副本）"));
    assert!(valid_suffix(" (Copy)"));
    assert!(!valid_suffix(""));
    assert!(!valid_suffix("   "));
    assert!(!valid_suffix("/../x"));
    assert!(!valid_suffix("a\\b"));
    assert!(!valid_suffix("a:b"));
    assert!(!valid_suffix("a\nb"));
    assert!(!valid_suffix(&"长".repeat(33)));
}

#[test]
fn request_uses_snake_case() {
    let req: OfficeDocxUnprotectedCopyRequest =
        serde_json::from_str(r#"{"path":"C:/w/a.docx","suffix":"（副本）"}"#).unwrap();
    assert_eq!(req.path, "C:/w/a.docx");
    assert_eq!(req.suffix, "（副本）");
}
