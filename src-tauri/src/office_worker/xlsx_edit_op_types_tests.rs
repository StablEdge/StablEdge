use super::super::types::{OfficeChangeSet, OfficeOp};
use super::*;

#[test]
fn set_range_values_round_trips_with_kind_tag() {
    let raw = serde_json::json!({
        "doc_kind": "xlsx",
        "ops": [
            {"kind": "xlsx_set_range_values", "sheet_id": "数据", "range": "B2:C3", "values": [["1", "=B2*2"], ["'001", ""]]},
            {"kind": "xlsx_set_range_values", "sheet_id": "1", "range": "A1:A100", "values": [[""]]}
        ]
    });
    let set: OfficeChangeSet = serde_json::from_value(raw.clone()).expect("deserialize");
    assert!(
        matches!(&set.ops[0], OfficeOp::XlsxSetRangeValues(op) if op.range == "B2:C3" && op.values[1][0] == "'001")
    );
    assert!(
        matches!(&set.ops[1], OfficeOp::XlsxSetRangeValues(XlsxSetRangeValuesOp { sheet_id, .. }) if sheet_id == "1")
    );
    assert_eq!(serde_json::to_value(&set).expect("serialize"), raw);
}

#[test]
fn set_range_values_requires_all_fields() {
    let raw = serde_json::json!({"kind": "xlsx_set_range_values", "sheet_id": "1", "range": "A1"});
    assert!(serde_json::from_value::<OfficeOp>(raw).is_err());
}
