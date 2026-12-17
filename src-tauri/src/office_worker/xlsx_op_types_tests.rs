use super::super::types::{OfficeChangeSet, OfficeOp};
use super::*;

fn parse(raw: serde_json::Value) -> OfficeOp {
    serde_json::from_value(raw).expect("parse op")
}

#[test]
fn legacy_cell_ops_keep_flat_wire_shape() {
    let raw = serde_json::json!({"kind": "xlsx_set_cell_value", "sheet_id": "1", "cell": "A1", "value": "x"});
    let op = parse(raw.clone());
    assert!(matches!(&op, OfficeOp::XlsxSetCellValue(v) if v.cell == "A1"));
    assert_eq!(serde_json::to_value(&op).expect("serialize"), raw);
}

#[test]
fn structural_ops_round_trip_with_kind_tag() {
    let raw = serde_json::json!({
        "doc_kind": "xlsx",
        "ops": [
            {"kind": "xlsx_insert_rows", "sheet_id": "1", "start_row": 3, "count": 2},
            {"kind": "xlsx_delete_cols", "sheet_id": "数据", "start_col": "C", "count": 1},
            {"kind": "xlsx_rename_sheet", "sheet_id": "1", "new_name": "汇总"},
            {"kind": "xlsx_set_freeze", "sheet_id": "1", "rows": 1, "cols": 0},
            {"kind": "xlsx_set_col_width", "sheet_id": "1", "start_col": "A", "end_col": "B", "width": 12.5},
            {"kind": "xlsx_set_row_height", "sheet_id": "1", "start_row": 2, "end_row": 2, "hidden": true}
        ]
    });
    let set: OfficeChangeSet = serde_json::from_value(raw.clone()).expect("deserialize");
    assert!(matches!(
        &set.ops[0],
        OfficeOp::XlsxInsertRows(XlsxRowsOp {
            start_row: 3,
            count: 2,
            ..
        })
    ));
    assert!(matches!(&set.ops[1], OfficeOp::XlsxDeleteCols(c) if c.start_col == "C"));
    assert_eq!(serde_json::to_value(&set).expect("serialize"), raw);
}

#[test]
fn style_patch_only_serializes_given_fields() {
    let op = parse(serde_json::json!({
        "kind": "xlsx_set_range_style", "sheet_id": "1", "range": "A1:C3",
        "style": {"bold": true, "h_align": "center", "border": "outside", "fill_color": ""}
    }));
    let OfficeOp::XlsxSetRangeStyle(style_op) = &op else {
        panic!("expected XlsxSetRangeStyle, got {op:?}");
    };
    assert_eq!(style_op.style.h_align, Some(XlsxHAlign::Center));
    assert_eq!(style_op.style.border, Some(XlsxBorderPreset::Outside));
    let back = serde_json::to_value(&op).expect("serialize");
    assert!(back["style"].get("italic").is_none());
    assert_eq!(back["style"]["fill_color"], "");
}

#[test]
fn unknown_enum_values_are_rejected() {
    let bad = serde_json::json!({
        "kind": "xlsx_set_range_style", "sheet_id": "1", "range": "A1",
        "style": {"h_align": "middle"}
    });
    assert!(serde_json::from_value::<OfficeOp>(bad).is_err());
}

#[test]
fn sort_replace_and_copy_style_defaults() {
    let sort = parse(serde_json::json!({
        "kind": "xlsx_sort_range", "sheet_id": "1", "range": "A1:D20", "keys": [{"col": "B"}]
    }));
    assert!(matches!(&sort, OfficeOp::XlsxSortRange(s) if !s.has_header && !s.keys[0].descending));
    let replace =
        parse(serde_json::json!({"kind": "xlsx_replace_text", "find": "a", "replace": "b"}));
    assert!(matches!(
        &replace,
        OfficeOp::XlsxReplaceText(r) if r.sheet_id.is_none() && !r.match_case && !r.whole_cell
    ));
    let copy = parse(serde_json::json!({
        "kind": "xlsx_copy_range_style", "sheet_id": "1", "target_range": "D1:F9", "source_range": "A1:C3"
    }));
    assert!(matches!(&copy, OfficeOp::XlsxCopyRangeStyle(c) if c.source_sheet_id.is_none()));
}
