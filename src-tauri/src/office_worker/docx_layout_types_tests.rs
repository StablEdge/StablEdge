//! 页眉 / 页脚绘制用的新增字段（run.field、部件的 frames / images、节的 pageNumberFormat）的 serde 契约：
//! worker JSON（camelCase）→ Rust → JSON 往返不丢字段；没有这些字段的老数据照常解析，序列化后也不出现这些键。

use serde_json::{json, Value};

use crate::office_worker::types::*;

fn page() -> Value {
    json!({
        "widthTwips": 11906,
        "heightTwips": 16838,
        "margin": { "topTwips": 1440, "rightTwips": 1800, "bottomTwips": 1440, "leftTwips": 1800 }
    })
}

/// 只有一个 run 的段落；field 不是 null 时挂在 run 上。
fn paragraph(id: &str, text: &str, field: Value) -> Value {
    let mut run = json!({
        "id": "r0",
        "text": text,
        "style": { "bold": false, "italic": false, "underline": false, "color": "", "sizeHalfPt": null }
    });
    if !field.is_null() {
        run["field"] = field;
    }
    json!({
        "kind": "paragraph",
        "id": id,
        "text": text,
        "numberingText": null,
        "style": { "align": "left" },
        "runs": [run]
    })
}

/// 与 office-worker `docx.inspect` 输出同形：一节、一个页眉页脚部件。
fn parse(section: Value, part: Value) -> DocxInspectResult {
    let value = json!({
        "page": page(),
        "blocks": [],
        "images": [],
        "twipsPerInch": 1440,
        "sections": [{ "page": page(), "blockCount": 0, "headerFooter": section }],
        "headerFooter": { "parts": [part] }
    });
    serde_json::from_value(value).expect("worker JSON 应能解析为 DocxInspectResult")
}

fn first_run(block: &DocxBlock) -> &DocxRun {
    let DocxBlock::Paragraph { runs, .. } = block else {
        panic!("应为段落");
    };
    &runs[0]
}

#[test]
fn header_footer_draw_fields_parse_and_round_trip() {
    let section = json!({
        "headerTwips": 851,
        "footerTwips": 992,
        "pageNumberStart": 3,
        "pageNumberFormat": "upperRoman",
        "header": {},
        "footer": { "primary": 0 }
    });
    let part = json!({
        "kind": "footer",
        "blocks": [paragraph("hf0-p0", "7", json!({ "kind": "page", "format": "upperRoman" }))],
        "frames": [{
            "before": 1,
            "xTwips": -964,
            "yTwips": 1,
            "hAnchor": "margin",
            "vAnchor": "text",
            "xAlign": "center",
            "wrap": "around",
            "blocks": [paragraph("hf0-f0-p0", "9", json!({ "kind": "numPages", "continued": true }))]
        }],
        "images": [{
            "kind": "image",
            "id": "hf0-img0",
            "relationshipId": "rId1",
            "path": "word/media/logo.png",
            "dataBase64": "iVBORw==",
            "mime": "image/png",
            "drawable": true
        }]
    });
    let model = parse(section, part);

    let settings = model.sections[0]
        .header_footer
        .as_ref()
        .expect("节的页眉页脚");
    assert_eq!(settings.page_number_format.as_deref(), Some("upperRoman"));
    assert_eq!(settings.page_number_start, Some(3));
    let set = model.header_footer.as_ref().expect("headerFooter");
    let part = &set.parts[0];
    let field = first_run(&part.blocks[0])
        .field
        .as_ref()
        .expect("run.field");
    assert_eq!(field.kind, "page");
    assert_eq!(field.format.as_deref(), Some("upperRoman"));
    assert_eq!(field.continued, None);

    let frame = &part.frames.as_deref().expect("frames")[0];
    assert_eq!(frame.before, 1);
    assert_eq!(frame.x_twips, Some(-964));
    assert_eq!(frame.y_twips, Some(1));
    assert_eq!(frame.width_twips, None);
    assert_eq!(frame.h_anchor.as_deref(), Some("margin"));
    assert_eq!(frame.v_anchor.as_deref(), Some("text"));
    assert_eq!(frame.x_align.as_deref(), Some("center"));
    assert_eq!(frame.wrap.as_deref(), Some("around"));
    let framed = first_run(&frame.blocks[0])
        .field
        .as_ref()
        .expect("框里的 run.field");
    assert_eq!(framed.kind, "numPages");
    assert_eq!(framed.continued, Some(true));

    let image = &part.images.as_deref().expect("images")[0];
    assert_eq!(image.id, "hf0-img0");
    assert_eq!(image.relationship_id, "rId1");
    assert_eq!(image.drawable, Some(true));

    // 宿主再序列化：camelCase 键齐全，且再解析一次结果不变。
    let first = serde_json::to_value(&model).unwrap();
    let text = first.to_string();
    let keys = "field continued format frames before xTwips yTwips hAnchor vAnchor xAlign wrap \
        pageNumberFormat";
    for key in keys.split_whitespace() {
        assert!(
            text.contains(&format!("\"{key}\":")),
            "序列化结果缺少键 {key}"
        );
    }
    assert_eq!(
        first["headerFooter"]["parts"][0]["images"][0]["id"],
        "hf0-img0"
    );
    let again: DocxInspectResult = serde_json::from_value(first.clone()).unwrap();
    assert_eq!(first, serde_json::to_value(&again).unwrap());
}

#[test]
fn header_footer_json_without_draw_fields_keeps_old_shape() {
    let section =
        json!({ "headerTwips": 851, "footerTwips": 992, "header": { "primary": 0 }, "footer": {} });
    let part = json!({ "kind": "header", "blocks": [paragraph("hf0-p0", "页眉", Value::Null)] });
    let model = parse(section, part);

    let set = model.header_footer.as_ref().expect("headerFooter");
    assert!(set.parts[0].frames.is_none() && set.parts[0].images.is_none());
    assert!(first_run(&set.parts[0].blocks[0]).field.is_none());
    let settings = model.sections[0]
        .header_footer
        .as_ref()
        .expect("节的页眉页脚");
    assert_eq!(settings.page_number_format, None);

    let first = serde_json::to_value(&model).unwrap();
    let text = first.to_string();
    for key in ["field", "frames", "pageNumberFormat"] {
        assert!(
            !text.contains(&format!("\"{key}\":")),
            "老数据序列化后不应出现键 {key}"
        );
    }
    assert!(first["headerFooter"]["parts"][0].get("images").is_none());
}
