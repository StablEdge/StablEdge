use super::super::types::{OfficeChangeSet, OfficeOp};
use super::*;

#[test]
fn polish_ops_round_trip_with_kind_tag() {
    let raw = serde_json::json!({
        "doc_kind": "xlsx",
        "ops": [
            {"kind": "xlsx_fill_range", "sheet_id": "1", "source": "A1:A2", "target": "A1:A10", "mode": "series"},
            {"kind": "xlsx_move_range", "sheet_id": "1", "source": "B2:C3", "dest_cell": "E5", "dest_sheet_id": "数据"},
            {"kind": "xlsx_delete_object", "sheet_id": "1", "object_id": "xl/drawings/drawing1.xml#3"}
        ]
    });
    let set: OfficeChangeSet = serde_json::from_value(raw.clone()).expect("deserialize");
    assert!(matches!(
        &set.ops[0],
        OfficeOp::XlsxFillRange(XlsxFillRangeOp {
            mode: Some(XlsxFillMode::Series),
            content: None,
            ..
        })
    ));
    assert!(matches!(&set.ops[1], OfficeOp::XlsxMoveRange(m) if m.dest_cell == "E5"));
    assert!(matches!(&set.ops[2], OfficeOp::XlsxDeleteObject(d) if d.object_id.ends_with("#3")));
    assert_eq!(serde_json::to_value(&set).expect("serialize"), raw);
}

#[test]
fn optional_fields_default_and_enums_use_snake_case() {
    let op: OfficeOp = serde_json::from_value(serde_json::json!({
        "kind": "xlsx_fill_range", "sheet_id": "1", "source": "A1", "target": "A1:D1", "content": "values_only"
    }))
    .expect("parse fill");
    assert!(matches!(
        &op,
        OfficeOp::XlsxFillRange(f) if f.mode.is_none() && f.content == Some(XlsxFillContent::ValuesOnly)
    ));
    let moved: OfficeOp = serde_json::from_value(serde_json::json!({
        "kind": "xlsx_move_range", "sheet_id": "1", "source": "A1", "dest_cell": "B1"
    }))
    .expect("parse move");
    let wire = serde_json::to_value(&moved).expect("serialize");
    assert!(wire.get("dest_sheet_id").is_none());
}

#[test]
fn object_ops_carry_the_shared_anchor() {
    let two_cell = serde_json::json!({
        "type": "twoCell", "editAs": "oneCell",
        "from": {"col": 1, "colOffEmu": 0.0, "row": 2, "rowOffEmu": 9525.0},
        "to": {"col": 4, "colOffEmu": 19050.0, "row": 8, "rowOffEmu": 0.0},
        "ext": null, "pos": null
    });
    let one_cell = serde_json::json!({
        "type": "oneCell", "editAs": null,
        "from": {"col": 0, "colOffEmu": 0.0, "row": 0, "rowOffEmu": 0.0},
        "to": null, "ext": {"cx": 952500.0, "cy": 476250.0}, "pos": null
    });
    let raw = serde_json::json!({
        "doc_kind": "xlsx",
        "ops": [
            {"kind": "xlsx_move_object", "sheet_id": "1", "object_id": "xl/drawings/drawing1.xml#3", "anchor": two_cell},
            {"kind": "xlsx_insert_image", "sheet_id": "1", "anchor": one_cell,
             "media_base64": "iVBORw0KGgo=", "mime": "image/png", "alt_text": "销量图"},
            {"kind": "xlsx_insert_image", "sheet_id": "汇总", "anchor": one_cell, "image_path": "D:/a.png", "name": "Logo"}
        ]
    });
    let set: OfficeChangeSet = serde_json::from_value(raw.clone()).expect("deserialize");
    assert!(matches!(&set.ops[0], OfficeOp::XlsxMoveObject(m) if m.anchor.to.is_some()));
    assert!(matches!(
        &set.ops[1],
        OfficeOp::XlsxInsertImage(i) if i.mime.as_deref() == Some("image/png") && i.image_path.is_none()
    ));
    assert!(matches!(&set.ops[2], OfficeOp::XlsxInsertImage(i) if i.media_base64.is_none()));
    assert_eq!(serde_json::to_value(&set).expect("serialize"), raw);
}

#[test]
fn object_op_rejects_unknown_anchor_type() {
    let bad = serde_json::from_value::<OfficeOp>(serde_json::json!({
        "kind": "xlsx_move_object", "sheet_id": "1", "object_id": "xl/drawings/drawing1.xml#3",
        "anchor": {"type": "floating", "editAs": null, "from": null, "to": null, "ext": null, "pos": null}
    }));
    assert!(bad.is_err());
}

#[test]
fn unknown_fill_mode_is_rejected() {
    let bad = serde_json::from_value::<OfficeOp>(serde_json::json!({
        "kind": "xlsx_fill_range", "sheet_id": "1", "source": "A1", "target": "A1:A3", "mode": "flash"
    }));
    assert!(bad.is_err());
}
