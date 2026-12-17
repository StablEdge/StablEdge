//! xlsx 宿主命令的入参与 op 序列化：worker 认的 kind 往返不变，未知 kind 在宿主就被拒。

use super::super::types::OfficeOp;
use super::*;

#[test]
fn xlsx_ops_round_trip_with_worker_kinds() {
    let raw = serde_json::json!({
        "doc_kind": "xlsx",
        "ops": [
            {"kind": "xlsx_set_cell_value", "sheet_id": "1", "cell": "A1", "value": "1"},
            {"kind": "xlsx_set_cell_formula", "sheet_id": "数据", "cell": "B1", "formula": "=A1*2"},
            {"kind": "xlsx_add_sheet", "name": "汇总"},
            {"kind": "xlsx_delete_sheet", "sheet_id": "2"}
        ]
    });
    let set: OfficeChangeSet = serde_json::from_value(raw.clone()).expect("deserialize");
    assert!(matches!(set.ops[1], OfficeOp::XlsxSetCellFormula { .. }));
    assert!(matches!(set.ops[2], OfficeOp::XlsxAddSheet { .. }));
    assert!(matches!(set.ops[3], OfficeOp::XlsxDeleteSheet { .. }));
    assert_eq!(serde_json::to_value(&set).expect("serialize"), raw);
}

#[test]
fn unknown_xlsx_op_is_rejected_before_reaching_worker() {
    let raw = serde_json::json!({
        "doc_kind": "xlsx",
        "ops": [{"kind": "xlsx_merge_cells", "sheet_id": "1"}]
    });
    assert!(serde_json::from_value::<OfficeChangeSet>(raw).is_err());
}

#[test]
fn save_request_accepts_agent_payload_without_data_url() {
    let req: OfficeSaveXlsxRequest = serde_json::from_value(serde_json::json!({
        "path": "book.xlsx",
        "data_url": null,
        "change_set": {"doc_kind": "xlsx", "ops": []},
        "thread_id": "t1",
        "action_name": "填表"
    }))
    .expect("request");
    assert!(req.data_url.is_none());
    assert_eq!(req.thread_id.as_deref(), Some("t1"));
}
