use serde_json::json;

use super::*;
use crate::tui_bridge::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED;

#[test]
fn capability_and_method_literals_are_fixed() {
    // tui `protocol/host_info.rs`、`protocol/doc.rs` 逐字照抄；两边各有一条单测钉住。
    assert_eq!(capabilities(), ["office.read", "office.restore"]);
    for method in [
        "office.versions.list",
        "office.versions.restore",
        "office.inspect",
        "office.xlsx.read_range",
        "office.xlsx.query",
        "office.open_external",
    ] {
        assert!(handles(method), "{method}");
    }
    for method in [
        "office.versions",
        "office.xlsx.edit",
        "office",
        "media.save_copy",
    ] {
        assert!(!handles(method), "{method}");
    }
}

#[tokio::test]
async fn restore_without_confirm_is_rejected_before_touching_the_host() {
    let params = json!({ "path": "C:/a.docx", "thread_id": "office-manual", "version_id": "v1" });
    let error = restore(&params).await.expect_err("confirm required");
    assert_eq!(error.code, MANAGE_CONFIRM_REQUIRED);
    let refused =
        json!({ "path": "C:/a.docx", "thread_id": "t", "version_id": "v1", "confirm": false });
    let error = restore(&refused).await.expect_err("confirm must be true");
    assert_eq!(error.code, MANAGE_CONFIRM_REQUIRED);
}

#[tokio::test]
async fn restore_needs_every_id() {
    for missing in ["path", "thread_id", "version_id"] {
        let mut params = json!({
            "path": "C:/a.docx", "thread_id": "t", "version_id": "v1", "confirm": true,
        });
        params.as_object_mut().expect("object").remove(missing);
        let error = restore(&params).await.expect_err(missing);
        assert_eq!(error.code, codes::BAD_REQUEST, "{missing}");
    }
}

#[test]
fn inspect_kind_follows_the_extension() {
    assert_eq!(kind_of("C:/x/report.DOCX").ok(), Some(OfficeKind::Docx));
    assert_eq!(kind_of("book.xlsx").ok(), Some(OfficeKind::Xlsx));
    assert_eq!(kind_of("/home/u/deck.pptx").ok(), Some(OfficeKind::Pptx));
    for path in ["notes.txt", "legacy.doc", "noext"] {
        let error = kind_of(path).expect_err(path);
        assert_eq!(error.code, codes::BAD_REQUEST);
        assert_eq!(
            error.detail.message_key.as_deref(),
            Some(text_keys::UNSUPPORTED_KIND)
        );
    }
}

#[test]
fn read_range_params_are_trimmed_and_optional() {
    let request = read_range_request(&json!({
        "path": "C:/b.xlsx", "range": " A1:C9 ", "sheet": " ", "thread_id": "",
    }))
    .expect("request");
    assert_eq!(request.path, "C:/b.xlsx");
    assert_eq!(request.range, "A1:C9");
    assert_eq!(request.sheet, None);
    assert_eq!(request.thread_id, None);
    let request = read_range_request(&json!({
        "path": "C:/b.xlsx", "range": "B2", "sheet": "Sheet2", "thread_id": "thread-1",
    }))
    .expect("request");
    assert_eq!(request.sheet.as_deref(), Some("Sheet2"));
    assert_eq!(request.thread_id.as_deref(), Some("thread-1"));
    let error = read_range_request(&json!({ "path": "C:/b.xlsx" })).expect_err("range");
    assert_eq!(error.code, codes::BAD_REQUEST);
}

#[test]
fn query_param_takes_the_session_query_shape() {
    let find = json!({
        "query": {
            "kind": "find", "sheetId": null, "range": null, "text": "total",
            "matchCase": false, "wholeCell": false, "lookIn": "values", "limit": 50,
        }
    });
    assert!(matches!(query_param(&find), Ok(XlsxQuery::Find(_))));
    assert!(matches!(
        query_param(&json!({ "query": { "kind": "sheets" } })),
        Ok(XlsxQuery::Sheets)
    ));
    for bad in [
        json!({}),
        json!({ "query": { "kind": "nope" } }),
        json!({ "query": 3 }),
    ] {
        let error = query_param(&bad).expect_err("bad query");
        assert_eq!(error.code, codes::BAD_REQUEST);
    }
}

#[tokio::test]
async fn query_rejects_non_workbooks_before_touching_the_host() {
    let params = json!({ "path": "C:/a.docx", "query": { "kind": "sheets" } });
    let error = xlsx_query(&params).await.expect_err("xlsx only");
    assert_eq!(error.code, codes::BAD_REQUEST);
}
