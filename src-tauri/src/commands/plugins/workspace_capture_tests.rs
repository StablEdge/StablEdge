use std::io::Cursor;

use image::io::Reader as ImageReader;
use image::{DynamicImage, ImageFormat, ImageOutputFormat, RgbImage};

use super::*;

/// 清单允许的 `max_long_edge` 上界（manifest schema 与 path_rules 一致）。
const MANIFEST_MAX_LONG_EDGE: u32 = 4096;
/// 比宿主硬上限小的声明值。
const SMALL_DECLARED: u32 = 1024;
/// 刚超过宿主硬上限，宽高比 2:1（图小一点，debug 下缩放也快）。
const WIDE: (u32, u32) = (2200, 1100);
const TALL: (u32, u32) = (600, 1300);
const STRIP: (u32, u32) = (5000, 1);

fn png(width: u32, height: u32) -> Vec<u8> {
    let mut out = Vec::new();
    DynamicImage::ImageRgb8(RgbImage::new(width, height))
        .write_to(&mut Cursor::new(&mut out), ImageOutputFormat::Png)
        .expect("encode test png");
    out
}

fn dimensions(bytes: &[u8]) -> (u32, u32) {
    ImageReader::with_format(Cursor::new(bytes), ImageFormat::Png)
        .into_dimensions()
        .expect("read test png dimensions")
}

#[test]
fn limit_takes_smaller_of_declared_and_host_cap() {
    assert_eq!(
        capture_long_edge_limit(MANIFEST_MAX_LONG_EDGE),
        HOST_CAPTURE_MAX_LONG_EDGE
    );
    assert_eq!(
        capture_long_edge_limit(HOST_CAPTURE_MAX_LONG_EDGE),
        HOST_CAPTURE_MAX_LONG_EDGE
    );
    assert_eq!(capture_long_edge_limit(SMALL_DECLARED), SMALL_DECLARED);
}

#[test]
fn within_limit_is_returned_byte_for_byte() {
    for (width, height) in [
        (SMALL_DECLARED, SMALL_DECLARED / 2),
        (1, HOST_CAPTURE_MAX_LONG_EDGE),
    ] {
        let original = png(width, height);
        let fitted = fit_capture_long_edge(original.clone(), MANIFEST_MAX_LONG_EDGE).expect("fit");
        assert_eq!(fitted, original, "{width}x{height} must not be re-encoded");
    }
}

#[test]
fn over_host_cap_scales_down_keeping_aspect_ratio() {
    let (width, height) = WIDE;
    let fitted = fit_capture_long_edge(png(width, height), MANIFEST_MAX_LONG_EDGE).expect("fit");
    let half = HOST_CAPTURE_MAX_LONG_EDGE / 2;
    assert_eq!(dimensions(&fitted), (HOST_CAPTURE_MAX_LONG_EDGE, half));
}

#[test]
fn smaller_declared_limit_wins_over_host_cap() {
    let (width, height) = TALL;
    let fitted = fit_capture_long_edge(png(width, height), SMALL_DECLARED).expect("fit");
    // 600 * 1024 / 1300 = 472.6，四舍五入为 473。
    assert_eq!(dimensions(&fitted), (473, SMALL_DECLARED));
}

#[test]
fn short_edge_never_collapses_to_zero() {
    let (width, height) = STRIP;
    assert_eq!(
        scaled_dimensions(width, height, HOST_CAPTURE_MAX_LONG_EDGE),
        (HOST_CAPTURE_MAX_LONG_EDGE, 1)
    );
    let fitted = fit_capture_long_edge(png(width, height), MANIFEST_MAX_LONG_EDGE).expect("fit");
    assert_eq!(dimensions(&fitted), (HOST_CAPTURE_MAX_LONG_EDGE, 1));
}

#[test]
fn undecodable_png_is_rejected_as_validation_error() {
    let mut bytes = png(WIDE.0, WIDE.1);
    bytes.truncate(bytes.len() / 2);
    let truncated = fit_capture_long_edge(bytes, MANIFEST_MAX_LONG_EDGE).expect_err("truncated");
    assert_eq!(truncated.code, "VALIDATION_FAILED");
    let garbage = fit_capture_long_edge(b"\x89PNG\r\n\x1a\nnot a png".to_vec(), SMALL_DECLARED);
    assert!(garbage.is_err());
}

#[test]
fn over_limit_decode_has_its_own_message() {
    use image::error::{LimitError, LimitErrorKind};

    let limits = ImageError::Limits(LimitError::from_kind(LimitErrorKind::InsufficientMemory));
    let too_large = decode_error(limits);
    assert_eq!(too_large.code, "VALIDATION_FAILED");
    assert!(
        too_large.message.contains("too large"),
        "{}",
        too_large.message
    );
    assert!(!too_large.message.contains("undecodable"));
    let other = decode_error(ImageError::IoError(
        std::io::ErrorKind::UnexpectedEof.into(),
    ));
    assert!(other.message.contains("undecodable"), "{}", other.message);
}

#[test]
fn capture_is_written_whole_under_final_name_with_no_temp_left() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("plugin-capture-x.png");
    let bytes = png(2, 1);
    write_then_rename(&path, &bytes).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    let names: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(names, [std::ffi::OsString::from("plugin-capture-x.png")]);
}

#[test]
fn failed_rename_leaves_no_temp_file() {
    let dir = tempfile::tempdir().unwrap();
    // 目标是已存在的非空目录：改名必然失败。
    let path = dir.path().join("plugin-capture-y.png");
    std::fs::create_dir(&path).unwrap();
    std::fs::write(path.join("keep"), b"x").unwrap();
    assert!(write_then_rename(&path, &png(1, 1)).is_err());
    let mut temp = path.as_os_str().to_owned();
    temp.push(CAPTURE_TEMP_SUFFIX);
    assert!(!std::path::Path::new(&temp).exists());
}

#[test]
fn capture_ids_must_be_short_ascii_tokens() {
    assert!(is_safe_capture_id(
        "thread-1_a",
        MAX_CAPTURE_THREAD_ID_BYTES
    ));
    assert!(!is_safe_capture_id("", MAX_CAPTURE_THREAD_ID_BYTES));
    assert!(!is_safe_capture_id("../x", MAX_CAPTURE_THREAD_ID_BYTES));
    let long = "a".repeat(MAX_CAPTURE_PROVIDER_ID_BYTES + 1);
    assert!(!is_safe_capture_id(&long, MAX_CAPTURE_PROVIDER_ID_BYTES));
}
