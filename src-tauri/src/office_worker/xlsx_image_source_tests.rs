//! Agent 插图来源：文件头识别、只挑出还没换成字节的 image_path。

use super::super::super::types::{OfficeChangeSet, OfficeOp};
use super::*;

#[test]
fn sniffs_supported_image_headers_only() {
    assert_eq!(sniff_image_mime(b"\x89PNG\r\n\x1a\n"), Some("image/png"));
    assert_eq!(
        sniff_image_mime(&[0xFF, 0xD8, 0xFF, 0xE0]),
        Some("image/jpeg")
    );
    assert_eq!(sniff_image_mime(b"GIF89a"), Some("image/gif"));
    assert_eq!(sniff_image_mime(b"BM\0\0"), Some("image/bmp"));
    assert_eq!(
        sniff_image_mime(b"RIFF\0\0\0\0WEBPVP8 "),
        Some("image/webp")
    );
    assert_eq!(sniff_image_mime(b"RIFF\0\0\0\0WAVE"), None);
    assert_eq!(sniff_image_mime(b"<svg"), None);
    assert_eq!(sniff_image_mime(b""), None);
}

#[test]
fn picks_only_unresolved_image_paths() {
    let anchor = serde_json::json!({
        "type": "oneCell", "editAs": null, "to": null, "pos": null,
        "from": {"col": 0, "colOffEmu": 0, "row": 0, "rowOffEmu": 0},
        "ext": {"cx": 952500, "cy": 952500}
    });
    let raw = serde_json::json!({
        "doc_kind": "xlsx",
        "ops": [
            {"kind": "xlsx_insert_image", "sheet_id": "1", "anchor": anchor, "image_path": "a.png"},
            {"kind": "xlsx_insert_image", "sheet_id": "1", "anchor": anchor,
             "media_base64": "iVBORw0KGgo=", "mime": "image/png"},
            {"kind": "xlsx_set_cell_value", "sheet_id": "1", "cell": "A1", "value": "x"}
        ]
    });
    let mut set: OfficeChangeSet = serde_json::from_value(raw).expect("deserialize");
    for path in image_paths_mut(&mut set) {
        *path = format!("D:/work/{path}");
    }
    assert!(matches!(
        &set.ops[0],
        OfficeOp::XlsxInsertImage(i) if i.image_path.as_deref() == Some("D:/work/a.png")
    ));
    assert!(matches!(&set.ops[1], OfficeOp::XlsxInsertImage(i) if i.image_path.is_none()));
}

#[test]
fn size_limit_matches_worker() {
    assert!(check_size(XLSX_IMAGE_MAX_BYTES).is_ok());
    let err = check_size(XLSX_IMAGE_MAX_BYTES + 1).unwrap_err();
    assert_eq!(err.code, OFFICE_OP_INVALID);
}
