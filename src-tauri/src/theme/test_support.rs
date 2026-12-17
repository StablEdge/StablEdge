//! 主题测试的样本构造：现场用 `ZipWriter` 拼 `.sdt`，图片用 `image` 编码，字体只拼一个
//! 最小的 sfnt（表目录 + `name` 表），视频只要容器头。

use super::error::ThemeResult;
use super::import::{import_package, ImportRequest};
use super::report::{ThemeImportStage, ThemeSource};
use serde_json::{json, Value};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use zip::write::SimpleFileOptions;

pub const APP_VERSION: &str = "0.4.6";

pub fn png(width: u32, height: u32) -> Vec<u8> {
    let image = image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
        width,
        height,
        image::Rgb([20, 90, 160]),
    ));
    let mut bytes = Vec::new();
    image
        .write_to(&mut Cursor::new(&mut bytes), image::ImageOutputFormat::Png)
        .unwrap();
    bytes
}

pub fn jpeg(width: u32, height: u32) -> Vec<u8> {
    let image = image::RgbImage::from_pixel(width, height, image::Rgb([200, 120, 40]));
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 80)
        .encode_image(&image)
        .unwrap();
    bytes
}

/// 只有一张 `name` 表的 TrueType：族名 `family`（Windows 平台、UTF-16BE）。
pub fn ttf(family: &str) -> Vec<u8> {
    let text: Vec<u8> = family.encode_utf16().flat_map(u16::to_be_bytes).collect();
    let mut name = Vec::new();
    for value in [0u16, 1, 18] {
        name.extend_from_slice(&value.to_be_bytes());
    }
    for value in [3u16, 1, 0x409, 1, text.len() as u16, 0] {
        name.extend_from_slice(&value.to_be_bytes());
    }
    name.extend_from_slice(&text);
    let mut out = vec![0x00, 0x01, 0x00, 0x00];
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&[0; 6]);
    out.extend_from_slice(b"name");
    out.extend_from_slice(&0u32.to_be_bytes());
    out.extend_from_slice(&28u32.to_be_bytes());
    out.extend_from_slice(&(name.len() as u32).to_be_bytes());
    out.extend_from_slice(&name);
    out
}

pub fn mp4() -> Vec<u8> {
    let mut out = b"\0\0\0\x18ftypisom\0\0\0\0isomavc1".to_vec();
    out.extend_from_slice(&[0u8; 256]);
    out
}

pub const LOGO_SVG: &str =
    r#"<svg viewBox="0 0 24 24" onload="x()"><path d="M0 0h24v24H0z"/></svg>"#;

/// 一个用到各类资源的合法 manifest。
pub fn manifest() -> Value {
    json!({
        "format": "stabledge-theme",
        "schemaVersion": 1,
        "id": "sea-breeze",
        "name": { "zh-CN": "海风", "en": "Sea Breeze" },
        "description": { "en": "Calm blue" },
        "version": "1.0.0",
        "author": "Ann",
        "minAppVersion": "0.4.6",
        "base": "both",
        "tokens": {
            "light": { "--fg": "#111111", "--surface": "#ffffff", "--radius-sm": "4px", "--not-listed": "#000" },
            "dark": { "--fg": "#eeeeee", "--surface": "#101418" }
        },
        "typography": { "offset": { "body": 1 }, "font": { "latin": "assets/fonts/sea.ttf" } },
        "layout": {
            "sidebarWidth": 240,
            "workspace": { "root": { "type": "split", "direction": "row", "ratio": 0.4, "children": [
                { "type": "leaf", "kind": "conversation" }, { "type": "leaf", "kind": "pluginSlot" }
            ] } }
        },
        "brand": { "logo": "assets/icons/logo.svg" },
        "login": {
            "background": { "video": ["assets/media/login.mp4"], "image": "assets/images/login.jpg", "veil": 0.5 },
            "tokens": { "light": { "--fg": "#222222", "--fg-muted": "#777777" } }
        },
        "splash": { "media": "assets/media/login.mp4", "background": { "light": "#ffffff", "dark": "#000000" } },
        "regions": { "conversation": { "image": "assets/images/login.jpg", "veil": 0.8 } },
        "icons": { "byName": { "settings": "assets/icons/logo.svg" } }
    })
}

pub fn valid_entries() -> Vec<(String, Vec<u8>)> {
    vec![
        (
            "manifest.json".into(),
            serde_json::to_vec(&manifest()).unwrap(),
        ),
        ("icon.png".into(), png(64, 64)),
        ("preview.png".into(), png(320, 200)),
        ("assets/images/login.jpg".into(), jpeg(64, 40)),
        ("assets/icons/logo.svg".into(), LOGO_SVG.as_bytes().to_vec()),
        ("assets/fonts/sea.ttf".into(), ttf("Sea Sans")),
        ("assets/media/login.mp4".into(), mp4()),
    ]
}

/// 换掉 / 加上一个条目。
pub fn with_entry(
    mut entries: Vec<(String, Vec<u8>)>,
    name: &str,
    bytes: Vec<u8>,
) -> Vec<(String, Vec<u8>)> {
    entries.retain(|(known, _)| known != name);
    entries.push((name.to_string(), bytes));
    entries
}

pub fn with_manifest(entries: Vec<(String, Vec<u8>)>, manifest: &Value) -> Vec<(String, Vec<u8>)> {
    with_entry(
        entries,
        "manifest.json",
        serde_json::to_vec(manifest).unwrap(),
    )
}

pub fn zip_bytes(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in entries {
        writer
            .start_file(name.as_str(), SimpleFileOptions::default())
            .unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

pub fn write_package(dir: &Path, name: &str, entries: &[(String, Vec<u8>)]) -> PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, zip_bytes(entries)).unwrap();
    path
}

pub fn import(package: &Path, themes_root: &Path, replace: Option<&str>) -> ThemeResult<String> {
    let cancel = AtomicBool::new(false);
    let mut progress = |_: ThemeImportStage, _: u64, _: u64, _: Option<&str>| {};
    import_package(ImportRequest {
        package,
        themes_root,
        app_version: APP_VERSION,
        source: ThemeSource::Imported,
        replace_theme_id: replace,
        cancel: &cancel,
        progress: &mut progress,
    })
}
