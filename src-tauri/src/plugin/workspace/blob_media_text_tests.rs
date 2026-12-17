//! 文本类 Blob：声明为 json / txt / md / csv 且内容是合法文本时按声明走，不被魔数误判；
//! md、csv 进对话框扩展名与类型白名单；允许集与 schema `blobMediaType` 一致。

use super::*;

const TEXT_TYPES: &[&str] = &["text/plain", "text/markdown", "text/csv"];

/// 这些前缀都是图片 / 音频 / 文档的魔数，同时也是普通文本可能的开头。
const MAGIC_LIKE_TEXT: &[&[u8]] = &[
    b"BMW 3 series notes",
    b"ID3 tags explained",
    b"%PDF- export failed, see log",
    b"PK\x03\x04 is the zip header",
    b"OggS and fLaC are audio magics",
    b"GIF89a was released in 1989",
];

#[test]
fn declared_text_starting_with_magic_bytes_is_accepted_as_declared() {
    for declared in TEXT_TYPES {
        for bytes in MAGIC_LIKE_TEXT {
            assert_eq!(
                resolve_media_type(bytes, Some(declared)),
                Some(*declared),
                "{declared} {:?}",
                String::from_utf8_lossy(bytes)
            );
        }
    }
}

#[test]
fn declared_json_starting_like_magic_still_requires_valid_json() {
    assert_eq!(
        resolve_media_type(br#"{"BM":1}"#, Some("application/json")),
        Some("application/json")
    );
    assert_eq!(
        resolve_media_type(b"%PDF-1.7 not json", Some("application/json")),
        Some("application/pdf"),
        "不是合法 JSON 时回落魔数判定，commit 时会因与声明不符被拒"
    );
}

#[test]
fn undeclared_or_binary_content_still_goes_through_magic() {
    assert_eq!(resolve_media_type(b"BM______", None), Some("image/bmp"));
    let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];
    assert_eq!(
        resolve_media_type(&png, Some("text/plain")),
        Some("image/png")
    );
    assert_eq!(
        resolve_media_type(&[0xff, 0xfe, 0x00], Some("text/csv")),
        None
    );
    assert_eq!(resolve_media_type(b"", Some("text/markdown")), None);
    assert_eq!(resolve_media_type(b"<svg/>", Some("image/png")), None);
}

#[test]
fn markdown_and_csv_are_openable_and_allowed() {
    assert_eq!(media_type_for_extension("md"), Some("text/markdown"));
    assert_eq!(media_type_for_extension("markdown"), Some("text/markdown"));
    assert_eq!(media_type_for_extension("csv"), Some("text/csv"));
    assert!(ALLOWED_MEDIA_TYPES.contains(&"text/markdown"));
    assert!(ALLOWED_MEDIA_TYPES.contains(&"text/csv"));
}

#[test]
fn allowed_media_types_match_schema_enum() {
    let schema: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../plugin/protocol/v2/workspace-bridge.schema.json"
    ))
    .expect("schema");
    let listed: Vec<&str> = schema["$defs"]["blobMediaType"]["enum"]
        .as_array()
        .expect("blobMediaType enum")
        .iter()
        .filter_map(serde_json::Value::as_str)
        .collect();
    assert_eq!(listed, ALLOWED_MEDIA_TYPES);
}
