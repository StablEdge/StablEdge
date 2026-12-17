use crate::budget::BudgetReader;
use crate::constants::*;
use crate::factory::ClassKind;
use crate::guard::{guard, guard_hresult, guard_option};
use crate::image::{decode, fit_size, target_edge, thumbnail_pixels, ThumbnailError};
use crate::path_filter::{
    attributes_readable, drive_readable, drive_root, is_remote_path, size_readable,
};
use crate::tip_text::{compose, generic, truncate};
use crate::worker::tip_for;
use stabledge_theme_peek::{read_summary, ThemeSummary, ICON_FILE, MANIFEST_FILE, MAX_ENTRIES};
use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};
use windows::Win32::Foundation::E_FAIL;
use windows_core::Result;
use zip::write::SimpleFileOptions;

const MANIFEST: &str = r#"{"format":"stabledge-theme","schemaVersion":1,"id":"sea","name":{"zh-CN":"海风","en":"Sea"},"description":{"en":"Calm\nblue"},"author":"Ann","version":"1.0"}"#;
const CENTRAL_HEADER: &[u8] = b"PK\x01\x02";
const CENTRAL_UNCOMPRESSED_SIZE_OFFSET: usize = 24;
/// 不用 0xFFFFFFFF：那是 ZIP64 标记，测的就不是“伪造大小”了。
const FORGED_SIZE: u32 = 0x7fff_0000;
const FILE_ATTRIBUTE_ARCHIVE: u32 = 0x20;
const DRIVE_FIXED: u32 = 3;

fn package(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in entries {
        writer
            .start_file(*name, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

/// 只有文件头和 IHDR 的 PNG：theme-peek 认得宽高，但解码一定失败。
fn png_header(width: u32, height: u32) -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    out.extend_from_slice(&13u32.to_be_bytes());
    out.extend_from_slice(b"IHDR");
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
    out
}

fn real_png(width: u32, height: u32, rgba: [u8; 4]) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        let pixels = (width * height) as usize;
        let data: Vec<u8> = rgba.iter().copied().cycle().take(pixels * 4).collect();
        writer.write_image_data(&data).unwrap();
    }
    out
}

fn thumbnail(bytes: Vec<u8>, cx: u32) -> std::result::Result<(u32, u32), ThumbnailError> {
    let reader = BudgetReader::new(Cursor::new(bytes), READ_BUDGET_BYTES);
    thumbnail_pixels(reader, cx).map(|pixels| (pixels.width, pixels.height))
}

fn summary(bytes: Vec<u8>) -> bool {
    read_summary(BudgetReader::new(Cursor::new(bytes), READ_BUDGET_BYTES)).is_ok()
}

#[test]
fn guard_turns_panic_into_e_fail() {
    let result: Result<()> = guard(|| panic!("boom"));
    assert_eq!(result.unwrap_err().code(), E_FAIL);
    assert_eq!(guard_hresult(|| panic!("boom")), E_FAIL);
    assert_eq!(guard_option::<u8>(|| panic!("boom")), None);
    assert_eq!(guard(|| Ok(7)).unwrap(), 7);
}

#[test]
fn budget_reader_fails_once_budget_is_spent() {
    let mut over = BudgetReader::new(Cursor::new(vec![1u8; 10]), 4);
    let mut out = Vec::new();
    assert!(over.read_to_end(&mut out).is_err());
    assert_eq!(out.len(), 4);

    let mut within = BudgetReader::new(Cursor::new(vec![1u8; 10]), 11);
    let mut all = Vec::new();
    within.read_to_end(&mut all).unwrap();
    assert_eq!(all.len(), 10);

    let good = package(&[(MANIFEST_FILE, MANIFEST.as_bytes())]);
    assert!(read_summary(BudgetReader::new(Cursor::new(good), 16)).is_err());
}

#[test]
fn good_package_scales_to_requested_edge() {
    let icon = real_png(512, 256, [255, 0, 0, 128]);
    let bytes = package(&[(MANIFEST_FILE, MANIFEST.as_bytes()), (ICON_FILE, &icon)]);
    assert_eq!(thumbnail(bytes.clone(), 256), Ok((256, 128)));
    assert_eq!(thumbnail(bytes, 1024), Ok((512, 256)));

    let pixels = decode(&real_png(2, 1, [255, 0, 0, 128])).unwrap();
    assert_eq!(pixels.bgra.get(..4), Some(&[0, 0, 128, 128][..]));
}

#[test]
fn cx_is_capped_at_1024() {
    let icon = real_png(1536, 768, [0, 128, 255, 255]);
    let bytes = package(&[(MANIFEST_FILE, MANIFEST.as_bytes()), (ICON_FILE, &icon)]);
    assert_eq!(thumbnail(bytes, 4096), Ok((1024, 512)));
    assert_eq!(target_edge(0), Err(ThumbnailError::BadSize));
    assert_eq!(target_edge(96), Ok(96));
    assert_eq!(fit_size(4000, 1, MAX_THUMBNAIL_EDGE), (1024, 1));
    assert_eq!(fit_size(100, 50, 256), (100, 50));
}

#[test]
fn bad_packages_are_errors_not_panics() {
    let icon = real_png(8, 8, [1, 2, 3, 255]);
    let good = package(&[(MANIFEST_FILE, MANIFEST.as_bytes()), (ICON_FILE, &icon)]);

    let truncated = good.get(..good.len() / 2).unwrap().to_vec();
    assert!(thumbnail(truncated.clone(), 256).is_err());
    assert!(!summary(truncated));

    let mut forged = good.clone();
    let mut start = 0;
    while let Some(found) = forged
        .get(start..)
        .and_then(|rest| rest.windows(4).position(|window| window == CENTRAL_HEADER))
    {
        let at = start + found + CENTRAL_UNCOMPRESSED_SIZE_OFFSET;
        forged[at..at + 4].copy_from_slice(&FORGED_SIZE.to_le_bytes());
        start = at;
    }
    assert!(thumbnail(forged.clone(), 256).is_err());
    assert!(!summary(forged));

    let names: Vec<String> = (0..=MAX_ENTRIES)
        .map(|index| format!("f{index}.txt"))
        .collect();
    let mut many: Vec<(&str, &[u8])> = vec![(MANIFEST_FILE, MANIFEST.as_bytes())];
    many.extend(names.iter().map(|name| (name.as_str(), &b"x"[..])));
    assert!(thumbnail(package(&many), 256).is_err());
    assert!(!summary(package(&many)));

    let huge = format!(
        r#"{{"format":"stabledge-theme","pad":"{}"}}"#,
        " ".repeat(300 * 1024)
    );
    assert!(!summary(package(&[(MANIFEST_FILE, huge.as_bytes())])));

    let depth = 5000;
    let deep = format!(
        r#"{{"format":"stabledge-theme","x":{}{}}}"#,
        "[".repeat(depth),
        "]".repeat(depth)
    );
    assert!(!summary(package(&[(MANIFEST_FILE, deep.as_bytes())])));

    let gif = package(&[
        (MANIFEST_FILE, MANIFEST.as_bytes()),
        (ICON_FILE, b"GIF89a...."),
    ]);
    assert_eq!(thumbnail(gif, 256), Err(ThumbnailError::NoImage));

    let big = png_header(4096, 4096);
    let big = package(&[(MANIFEST_FILE, MANIFEST.as_bytes()), (ICON_FILE, &big)]);
    assert_eq!(thumbnail(big, 256), Err(ThumbnailError::TooLarge));

    let broken = png_header(64, 64);
    let broken = package(&[(MANIFEST_FILE, MANIFEST.as_bytes()), (ICON_FILE, &broken)]);
    assert_eq!(thumbnail(broken, 256), Err(ThumbnailError::Decode));

    let not_theme = package(&[
        (MANIFEST_FILE, br#"{"format":"other"}"#),
        (ICON_FILE, &icon),
    ]);
    assert_eq!(thumbnail(not_theme, 256), Err(ThumbnailError::Package));
    assert_eq!(
        thumbnail(b"not a zip".to_vec(), 256),
        Err(ThumbnailError::Package)
    );
}

#[test]
fn remote_and_device_paths_are_skipped() {
    for path in [
        r"\\server\share\a.sdt",
        r"\\?\UNC\server\share\a.sdt",
        r"\\?\unc\server\share\a.sdt",
        r"\\.\pipe\a.sdt",
        r"\\server@SSL\DavWWWRoot\themes\a.sdt",
        r"\\server\DavWWWRoot\a.sdt",
        "//server/share/a.sdt",
        "https://example.com/a.sdt",
    ] {
        assert!(is_remote_path(path), "{path}");
        assert_eq!(tip_for(path), None, "{path}");
    }
    for path in [r"C:\Users\ann\a.sdt", r"\\?\D:\themes\a.sdt"] {
        assert!(!is_remote_path(path), "{path}");
    }
}

#[test]
fn drive_and_attribute_filters() {
    assert_eq!(drive_root(r"C:\a.sdt").as_deref(), Some(r"C:\"));
    assert_eq!(drive_root(r"\\?\d:\x\a.sdt").as_deref(), Some(r"d:\"));
    assert_eq!(drive_root(r"relative\a.sdt"), None);
    assert_eq!(drive_root(r"\\?\Volume{0000}\a.sdt"), None);

    assert!(drive_readable(DRIVE_FIXED));
    for kind in [DRIVE_REMOTE, DRIVE_CDROM, DRIVE_UNKNOWN, DRIVE_NO_ROOT_DIR] {
        assert!(!drive_readable(kind), "{kind}");
    }

    assert!(attributes_readable(FILE_ATTRIBUTE_ARCHIVE));
    for flag in [
        FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_ATTRIBUTE_OFFLINE,
        FILE_ATTRIBUTE_RECALL_ON_OPEN,
        FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
    ] {
        assert!(
            !attributes_readable(FILE_ATTRIBUTE_ARCHIVE | flag),
            "{flag:#x}"
        );
    }

    assert!(size_readable(MAX_PACKAGE_BYTES));
    assert!(!size_readable(MAX_PACKAGE_BYTES + 1));
}

fn sample_summary() -> ThemeSummary {
    ThemeSummary {
        name: BTreeMap::from([
            ("zh-CN".to_owned(), "海风".to_owned()),
            ("en".to_owned(), "Sea".to_owned()),
        ]),
        description: BTreeMap::from([("en".to_owned(), "Calm\nblue".to_owned())]),
        author: Some("Ann".to_owned()),
        version: Some("1.0".to_owned()),
        ..Default::default()
    }
}

#[test]
fn tip_text_is_localized_and_two_lines() {
    let summary = sample_summary();
    assert_eq!(
        compose(&summary, "zh-CN").as_deref(),
        Some("海风 · Ann · 1.0\nCalm blue")
    );
    assert_eq!(
        compose(&summary, "en-US").as_deref(),
        Some("Sea · Ann · 1.0\nCalm blue")
    );

    let no_author = ThemeSummary {
        author: None,
        description: BTreeMap::new(),
        ..sample_summary()
    };
    assert_eq!(compose(&no_author, "en").as_deref(), Some("Sea · 1.0"));

    let only_description = ThemeSummary {
        description: BTreeMap::from([("en".to_owned(), "Text".to_owned())]),
        ..Default::default()
    };
    assert_eq!(compose(&only_description, "en").as_deref(), Some("Text"));
    assert_eq!(compose(&ThemeSummary::default(), "en"), None);

    assert_eq!(generic(r"C:\themes\海风.sdt").as_deref(), Some("海风.sdt"));
    assert_eq!(generic(""), None);
}

#[test]
fn tip_lines_are_truncated() {
    let long = "名".repeat(MAX_TIP_LINE_CHARS * 2);
    let summary = ThemeSummary {
        name: BTreeMap::from([("en".to_owned(), long.clone())]),
        description: BTreeMap::from([("en".to_owned(), long)]),
        ..Default::default()
    };
    let tip = compose(&summary, "en").unwrap();
    let lines: Vec<&str> = tip.split(TIP_LINE_BREAK).collect();
    assert_eq!(lines.len(), 2);
    for line in lines {
        assert_eq!(line.chars().count(), MAX_TIP_LINE_CHARS);
        assert!(line.ends_with(TIP_ELLIPSIS));
    }
    assert_eq!(truncate("abc", 3), "abc");
    assert_eq!(truncate("abcd", 3), "ab…");
}

#[test]
fn local_package_tip_is_read_through_worker() {
    let dir = std::env::temp_dir().join(format!("stabledge-theme-shell-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("sea.sdt");
    std::fs::write(&path, package(&[(MANIFEST_FILE, MANIFEST.as_bytes())])).unwrap();
    let tip = tip_for(path.to_str().unwrap());
    std::fs::remove_dir_all(&dir).unwrap();
    assert!(tip.unwrap().contains("Ann · 1.0"));
}

#[test]
fn class_ids_map_to_kinds() {
    assert_eq!(
        ClassKind::from_clsid(&CLSID_THUMBNAIL),
        Some(ClassKind::Thumbnail)
    );
    assert_eq!(
        ClassKind::from_clsid(&CLSID_INFOTIP),
        Some(ClassKind::InfoTip)
    );
    assert_eq!(
        ClassKind::from_clsid(&windows_core::GUID::from_u128(0)),
        None
    );
}
