use std::path::Path;

use serde_json::{json, Value};

use super::*;

/// 单测用的小上限：两张、每张 8 字节。
const SMALL: Limits = Limits { count: 2, bytes: 8 };

fn write(dir: &Path, name: &str, bytes: usize) -> String {
    let path = dir.join(name);
    std::fs::write(&path, vec![0_u8; bytes]).unwrap();
    path.to_string_lossy().into_owned()
}

fn params(paths: &[&str]) -> Value {
    let list: Vec<Value> = paths.iter().map(|path| json!({ "path": path })).collect();
    json!({ "thread_id": "thread-1", "text": "hi", "attachments": list })
}

fn key_of(result: Result<Vec<Value>, BridgeError>) -> (String, Option<String>) {
    let error = result.unwrap_err();
    (error.code, error.detail.message_key)
}

#[test]
fn missing_or_null_attachments_mean_none() {
    assert!(image_attachments(&json!({ "text": "hi" }))
        .unwrap()
        .is_empty());
    assert!(image_attachments(&json!({ "attachments": null }))
        .unwrap()
        .is_empty());
    assert!(image_attachments(&json!({ "attachments": [] }))
        .unwrap()
        .is_empty());
}

#[test]
fn a_valid_image_maps_to_the_gui_image_attachment_shape() {
    let dir = tempfile::tempdir().unwrap();
    let path = write(dir.path(), "Shot.JPG", 4);
    let list = parse(&params(&[&path]), SMALL).unwrap();
    assert_eq!(
        list,
        vec![json!({ "path": path, "name": "Shot.JPG", "mime_type": "image/jpeg" })]
    );
    // 壳给的显示名照用；给的类型不在白名单里就按扩展名推断。
    let given = json!({ "attachments": [{ "path": path, "name": "a", "mime_type": "text/html" }] });
    let list = parse(&given, SMALL).unwrap();
    assert_eq!(list[0]["name"], "a");
    assert_eq!(list[0]["mime_type"], "image/jpeg");
}

#[test]
fn relative_path_is_rejected() {
    let (code, key) = key_of(parse(&params(&["shot.png"]), SMALL));
    assert_eq!(code, codes::BAD_REQUEST);
    assert_eq!(key.as_deref(), Some(keys::ATTACHMENT_NOT_ABSOLUTE));
}

#[test]
fn missing_file_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("gone.png").to_string_lossy().into_owned();
    let error = parse(&params(&[&path]), SMALL).unwrap_err();
    assert_eq!(error.code, codes::BAD_REQUEST);
    assert_eq!(
        error.detail.message_key.as_deref(),
        Some(keys::ATTACHMENT_NOT_FOUND)
    );
    assert_eq!(error.detail.params, vec![("path".to_owned(), path)]);
}

#[test]
fn a_directory_is_not_a_regular_file() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("pics.png");
    std::fs::create_dir(&folder).unwrap();
    let path = folder.to_string_lossy().into_owned();
    let (code, key) = key_of(parse(&params(&[&path]), SMALL));
    assert_eq!(code, codes::BAD_REQUEST);
    assert_eq!(key.as_deref(), Some(keys::ATTACHMENT_NOT_FOUND));
}

#[test]
fn non_image_extension_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    // svg 本地按图片预览，但不进模型图片通道。
    for name in ["notes.pdf", "logo.svg"] {
        let path = write(dir.path(), name, 1);
        let (code, key) = key_of(parse(&params(&[&path]), SMALL));
        assert_eq!(code, codes::BAD_REQUEST);
        assert_eq!(key.as_deref(), Some(keys::ATTACHMENT_NOT_IMAGE));
    }
}

#[test]
fn too_many_attachments_carry_the_limit() {
    let dir = tempfile::tempdir().unwrap();
    let path = write(dir.path(), "a.png", 1);
    let error = parse(&params(&[&path, &path, &path]), SMALL).unwrap_err();
    assert_eq!(error.code, codes::TOO_MANY_ATTACHMENTS);
    assert_eq!(
        error.detail.message_key.as_deref(),
        Some(keys::ATTACHMENT_TOO_MANY)
    );
    assert_eq!(error.detail.extra["limit"], 2);
    assert_eq!(parse(&params(&[&path, &path]), SMALL).unwrap().len(), 2);
}

#[test]
fn oversized_image_carries_path_and_byte_limit() {
    let dir = tempfile::tempdir().unwrap();
    let path = write(dir.path(), "big.webp", 9);
    let error = parse(&params(&[&path]), SMALL).unwrap_err();
    assert_eq!(error.code, codes::ATTACHMENT_TOO_LARGE);
    assert_eq!(
        error.detail.message_key.as_deref(),
        Some(keys::ATTACHMENT_TOO_LARGE)
    );
    assert_eq!(error.detail.extra["path"], path.as_str());
    assert_eq!(error.detail.extra["limit"], 8);
    // 正好等于上限可以。
    let exact = write(dir.path(), "edge.webp", 8);
    assert_eq!(parse(&params(&[&exact]), SMALL).unwrap().len(), 1);
}

#[test]
fn malformed_attachments_are_bad_requests() {
    for bad in [
        json!({ "attachments": "a.png" }),
        json!({ "attachments": [{ "name": "a.png" }] }),
        json!({ "attachments": [{ "path": 3 }] }),
    ] {
        let (code, key) = key_of(parse(&bad, SMALL));
        assert_eq!(code, codes::BAD_REQUEST);
        assert_eq!(key.as_deref(), Some(keys::ATTACHMENTS_INVALID));
    }
}
