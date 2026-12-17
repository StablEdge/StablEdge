use super::*;

#[test]
fn request_accepts_python_payload() {
    let req: OfficeXlsxReadSummaryRequest = serde_json::from_value(serde_json::json!({
        "path": "a.xlsx",
        "thread_id": "thread-1",
    }))
    .expect("full payload");
    assert_eq!(req.path, "a.xlsx");
    assert_eq!(req.thread_id.as_deref(), Some("thread-1"));

    let minimal: OfficeXlsxReadSummaryRequest =
        serde_json::from_value(serde_json::json!({ "path": "a.xlsx" }))
            .expect("thread_id is optional");
    assert!(minimal.thread_id.is_none());
}

#[test]
fn worker_params_are_camel_case() {
    let params = WorkerReadSummaryParams {
        path: "C:/a.xlsx".into(),
        tmp_dir: "C:/tmp".into(),
    };
    let value = serde_json::to_value(&params).expect("serialize");
    assert_eq!(
        value,
        serde_json::json!({ "path": "C:/a.xlsx", "tmpDir": "C:/tmp" })
    );
}

#[test]
fn response_round_trips_worker_result() {
    let raw = serde_json::json!({
        "maxCells": 200,
        "sheets": [{
            "sheetId": "s1",
            "name": "Data",
            "visibility": "visible",
            "rowCount": 50000,
            "colCount": 3,
            "freezeRows": 1,
            "freezeCols": 0,
            "merges": ["A1:C1"],
            "mergeCount": 1,
            "cells": [
                { "ref": "A1", "value": "Total", "formula": null },
                { "ref": "B2", "value": "6", "formula": "SUM(A1:A3)" },
                { "ref": "C2", "value": "x" },
            ],
            "truncated": true,
        }],
    });
    let res: OfficeXlsxReadSummaryResponse = serde_json::from_value(raw).expect("worker result");
    let sheet = &res.sheets[0];
    assert_eq!(res.max_cells, 200);
    assert_eq!(sheet.row_count, 50000);
    assert_eq!(sheet.cells[1].cell_ref, "B2");
    assert_eq!(sheet.cells[1].formula.as_deref(), Some("SUM(A1:A3)"));
    assert!(sheet.cells[2].formula.is_none());
    let back = serde_json::to_value(&res).expect("serialize");
    assert_eq!(back["maxCells"], 200);
    assert_eq!(back["sheets"][0]["cells"][0]["ref"], "A1");
    assert_eq!(back["sheets"][0]["freezeRows"], 1);
}
