use super::*;

#[test]
fn request_accepts_python_payload() {
    let req: OfficeXlsxReadRangeRequest = serde_json::from_value(serde_json::json!({
        "path": "a.xlsx",
        "range": "A1:C2",
        "sheet": "Data",
        "thread_id": "thread-1",
    }))
    .expect("full payload");
    assert_eq!(req.range, "A1:C2");
    assert_eq!(req.sheet.as_deref(), Some("Data"));
    assert_eq!(req.thread_id.as_deref(), Some("thread-1"));

    let minimal: OfficeXlsxReadRangeRequest =
        serde_json::from_value(serde_json::json!({ "path": "a.xlsx", "range": "B2" }))
            .expect("sheet and thread_id are optional");
    assert!(minimal.sheet.is_none());
    assert!(minimal.thread_id.is_none());
}

#[test]
fn worker_params_are_camel_case_and_skip_empty_sheet() {
    let params = WorkerReadRangeParams {
        path: "C:/a.xlsx".into(),
        tmp_dir: "C:/tmp".into(),
        sheet: None,
        range: "A1",
    };
    let value = serde_json::to_value(&params).expect("serialize");
    assert_eq!(
        value,
        serde_json::json!({ "path": "C:/a.xlsx", "tmpDir": "C:/tmp", "range": "A1" })
    );
}

#[test]
fn response_round_trips_worker_result() {
    let raw = serde_json::json!({
        "sheetId": "s1",
        "sheetName": "Data",
        "sheets": ["Data", "汇总"],
        "range": "A1:A20000",
        "requested": "A1:A20005",
        "truncated": true,
        "rows": [{ "r": 0, "cells": [{ "c": 0, "s": 0, "t": "n", "v": "1", "n": 1.0 }] }],
    });
    let res: OfficeXlsxReadRangeResponse = serde_json::from_value(raw).expect("worker result");
    assert!(res.truncated);
    assert_eq!(res.sheets.len(), 2);
    assert_eq!(res.rows[0].cells[0].v, "1");
    let back = serde_json::to_value(&res).expect("serialize");
    assert_eq!(back["sheetName"], "Data");
    assert_eq!(back["rows"][0]["cells"][0]["t"], "n");
}
