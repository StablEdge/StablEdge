//! 导入链路的拒绝样本：条目名与扩展名、内容问题、包形状上限、manifest 问题。

use super::codes;
use super::import_tests::assert_clean;
use super::test_support::*;
use serde_json::json;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;

type Entries = Vec<(String, Vec<u8>)>;

const MIB: usize = 1024 * 1024;

fn rejected_bytes(bytes: Vec<u8>) -> &'static str {
    let dir = tempfile::tempdir().unwrap();
    let package = dir.path().join("bad.sdt");
    std::fs::write(&package, bytes).unwrap();
    let root = dir.path().join("themes");
    let error = import(&package, &root, None).unwrap_err();
    assert_clean(&root, 0);
    error.code
}

fn rejected(entries: Entries) -> &'static str {
    rejected_bytes(zip_bytes(&entries))
}

fn manifest_with(pointer: &str, value: serde_json::Value) -> Entries {
    let mut manifest = manifest();
    *manifest.pointer_mut(pointer).unwrap() = value;
    with_manifest(valid_entries(), &manifest)
}

#[test]
fn entry_names_and_extensions_are_rejected_before_extracting() {
    let png = png(8, 8);
    let cases = [
        ("../evil.png", codes::ENTRY_UNSAFE),
        ("assets\\images\\evil.png", codes::ENTRY_UNSAFE),
        ("assets/images/evil.js", codes::EXTENSION_REJECTED),
        ("index.html", codes::EXTENSION_REJECTED),
        ("assets/images/Login.jpg", codes::ENTRY_DUPLICATE),
    ];
    for (name, code) in cases {
        assert_eq!(
            rejected(with_entry(valid_entries(), name, png.clone())),
            code,
            "{name}"
        );
    }
}

#[test]
fn content_problems_are_rejected() {
    let missing_font: Entries = valid_entries()
        .into_iter()
        .filter(|(name, _)| name != "assets/fonts/sea.ttf")
        .collect();
    assert_eq!(rejected(missing_font), codes::ASSET_MISSING);
    let no_manifest: Entries = valid_entries()
        .into_iter()
        .filter(|(name, _)| name != "manifest.json")
        .collect();
    assert_eq!(rejected(no_manifest), codes::MANIFEST_MISSING);
    assert_eq!(
        rejected(with_entry(
            valid_entries(),
            "assets/images/login.jpg",
            png(8, 8)
        )),
        codes::HEADER_MISMATCH
    );
    assert_eq!(
        rejected(with_entry(
            valid_entries(),
            "assets/icons/logo.svg",
            b"<svg><g></svg>".to_vec()
        )),
        codes::SVG_INVALID
    );
    let mut bad_font = vec![0x00, 0x01, 0x00, 0x00, 0xff, 0xff];
    bad_font.extend_from_slice(&[0; 64]);
    assert_eq!(
        rejected(with_entry(
            valid_entries(),
            "assets/fonts/sea.ttf",
            bad_font
        )),
        codes::FONT_INVALID
    );
    assert_eq!(
        rejected_bytes(b"not a zip".to_vec()),
        codes::PACKAGE_INVALID
    );
}

#[test]
fn archive_shape_limits_are_enforced() {
    let mut many = valid_entries();
    let svg = LOGO_SVG.as_bytes().to_vec();
    while many.len() <= super::constants::MAX_ENTRIES {
        let name = format!("assets/icons/i{}.svg", many.len());
        many.push((name, svg.clone()));
    }
    assert_eq!(rejected(many), codes::TOO_MANY_ENTRIES);
    let zeros = with_entry(valid_entries(), "assets/images/zero.png", vec![0; 2 * MIB]);
    assert_eq!(rejected(zeros), codes::COMPRESSION_RATIO);

    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in valid_entries() {
        writer
            .start_file(name.as_str(), SimpleFileOptions::default())
            .unwrap();
        writer.write_all(&bytes).unwrap();
    }
    writer
        .add_symlink(
            "assets/images/link.png",
            "../../secret",
            SimpleFileOptions::default(),
        )
        .unwrap();
    assert_eq!(
        rejected_bytes(writer.finish().unwrap().into_inner()),
        codes::ENTRY_SYMLINK
    );
}

#[test]
fn manifest_problems_are_rejected() {
    assert_eq!(
        rejected(manifest_with("/tokens/light/--fg", json!("#zzzzzz"))),
        codes::TOKEN_VALUE_INVALID
    );
    assert_eq!(
        rejected(manifest_with(
            "/brand/logo",
            json!("https://example.invalid/logo.svg")
        )),
        codes::EXTERNAL_LINK
    );
    assert_eq!(
        rejected(manifest_with("/schemaVersion", json!(2))),
        codes::SCHEMA_TOO_NEW
    );
    assert_eq!(
        rejected(manifest_with("/minAppVersion", json!("9.0.0"))),
        codes::APP_TOO_OLD
    );
    assert_eq!(
        rejected(manifest_with(
            "/layout/workspace/root",
            json!({ "type": "leaf", "leafId": "plugin:demo" })
        )),
        codes::LAYOUT_INVALID
    );
}
