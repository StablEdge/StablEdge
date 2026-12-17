//! 打开着的对话里按条目取的两样：`message.thinking`（bridgeThinking.ts `handleThinking`，算法在共用
//! 投影 `view::thinking_text`）与 `attachment.preview`（bridgePreview.ts）。
//!
//! 图片预览：图形版在 webview 里用 canvas 缩放编码，宿主这里用 `image` 解码（只启用了 PNG / JPEG，
//! 其余格式与图形版读不到 HEIC 一样回「读不到」），同样先降质量、再缩边长，base64 不超过预算。
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use base64::Engine as _;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, RgbImage};
use regex::Regex;
use serde_json::{json, Value};

use super::super::view::{self, ThreadInput};
use super::ack::{self, code, fail, Ack, Fail};
use super::inputs;

const PREVIEW_DEFAULT_MAX: u32 = 800;
const PREVIEW_MIN: u32 = 64;
const PREVIEW_MAX: u32 = 1600;
/// base64 正文的上限，给帧信封留余量（`PREVIEW_MAX_BASE64`）。
const PREVIEW_MAX_BASE64: usize = 56 * 1024;
const QUALITIES: [u8; 3] = [80, 65, 50];
const SHRINK: f64 = 0.75;
/// 读原图的上限（`PREVIEW_SOURCE_MAX_BYTES`）。
const PREVIEW_SOURCE_MAX_BYTES: u64 = 10 * 1024 * 1024;
/// 解码的边长与内存上限，挡住伪造头部与解压炸弹（同 `file_manager::thumbnail`）。
const DECODE_MAX_DIMENSION: u32 = 16_384;
const DECODE_MAX_ALLOC: u64 = 128 * 1024 * 1024;
/// messageAttachments.ts `FILE_MARKER_RE`。
const FILE_MARKER: &str = r"<file:([^|>]+)\|([^|>]+)\|([^>|]*)(?:\|([^>]+))?>";
const DIRECTORY_KIND: &str = "directory";
/// messageAttachments.ts `MIME_BY_EXT` 里的图片扩展名。
const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "heic"];

/// 校验 `conversation_id` / `message_id`，读出这条对话的段。
async fn segments_of(body: &Value) -> Result<Vec<Value>, Fail> {
    let thread_id = ack::str_of(body, "conversation_id");
    let message_id = ack::str_of(body, "message_id");
    if thread_id.is_empty() || message_id.is_empty() {
        return Err(Fail::new(code::BAD_REQUEST, "missing_id"));
    }
    let mut core = super::core().await;
    let Some(info) = inputs::thread(&mut core, thread_id).await else {
        return Err(Fail::new(code::NOT_FOUND, ""));
    };
    Ok(inputs::window(&mut core, &info).await)
}

/// `message.thinking {conversation_id, message_id}`。
pub(super) async fn thinking(body: &Value) -> Ack {
    let thread = ThreadInput {
        segments: segments_of(body).await?,
        ..ThreadInput::default()
    };
    match view::thinking_text(&thread, ack::str_of(body, "message_id")) {
        Some((text, truncated)) => Ok(json!({ "text": text, "truncated": truncated })),
        None => fail(code::NOT_FOUND, ""),
    }
}

/// 正文里第 `index` 个附件标记：`(文件名, 路径, 是不是目录)`。
fn marker_at(content: &str, index: usize) -> Option<(String, String, bool)> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(FILE_MARKER).expect("file marker pattern is valid"));
    let caps = re.captures_iter(content).nth(index)?;
    let directory = caps
        .get(4)
        .is_some_and(|kind| kind.as_str() == DIRECTORY_KIND);
    Some((caps[2].to_owned(), caps[3].to_owned(), directory))
}

/// messageAttachments.ts `mimeOf(...).startsWith("image/")`。
fn is_image(name: &str, directory: bool) -> bool {
    let ext = name
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase());
    !directory && ext.is_some_and(|ext| IMAGE_EXTS.contains(&ext.as_str()))
}

/// bridgePreview.ts `clampMax`。
fn clamp_max(raw: Option<&Value>) -> u32 {
    let wanted = raw
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .map_or(f64::from(PREVIEW_DEFAULT_MAX), f64::round);
    wanted.clamp(f64::from(PREVIEW_MIN), f64::from(PREVIEW_MAX)) as u32
}

/// `index` 要是整数（JS `Number.isInteger`）；负数找不到附件。
fn index_of(body: &Value) -> Option<Option<usize>> {
    let raw = body.get("index").and_then(Value::as_f64)?;
    if !raw.is_finite() || raw.fract() != 0.0 {
        return None;
    }
    Some((raw >= 0.0).then_some(raw as usize))
}

/// `attachment.preview {conversation_id, message_id, index, max?}`。
pub(super) async fn attachment(body: &Value) -> Ack {
    let Some(index) = index_of(body) else {
        return fail(code::BAD_REQUEST, "missing_id");
    };
    let segments = segments_of(body).await?;
    let message_id = ack::str_of(body, "message_id");
    let segment = segments.iter().find(|s| ack::str_of(s, "id") == message_id);
    let Some(segment) = segment.filter(|s| ack::str_of(s, "segType") == "user") else {
        return fail(code::NOT_FOUND, "message not found");
    };
    let content = ack::str_of(segment, "content");
    let Some((name, path, directory)) = index.and_then(|index| marker_at(content, index)) else {
        return fail(code::NOT_FOUND, "attachment not found");
    };
    if !is_image(&name, directory) {
        return fail(code::BAD_REQUEST, "not an image");
    }
    let max = clamp_max(body.get("max"));
    let path = PathBuf::from(path);
    let preview = crate::runtime::spawn_blocking(move || {
        let raw = read_source(&path)?;
        Some(encode(&raw, max))
    })
    .await
    .ok()
    .flatten();
    match preview {
        None => fail(code::NOT_FOUND, "image file is missing or unsupported"),
        Some(None) => fail(code::BAD_REQUEST, "could not decode the image"),
        Some(Some(preview)) => Ok(preview),
    }
}

fn read_source(path: &Path) -> Option<Vec<u8>> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > PREVIEW_SOURCE_MAX_BYTES {
        return None;
    }
    std::fs::read(path).ok()
}

fn decode(raw: &[u8]) -> Option<DynamicImage> {
    let mut reader = image::io::Reader::new(Cursor::new(raw))
        .with_guessed_format()
        .ok()?;
    let mut limits = image::io::Limits::default();
    limits.max_image_width = Some(DECODE_MAX_DIMENSION);
    limits.max_image_height = Some(DECODE_MAX_DIMENSION);
    limits.max_alloc = Some(DECODE_MAX_ALLOC);
    reader.limits(limits);
    reader.decode().ok()
}

/// JPEG 没有透明：铺白底（同图形版先 `fillRect` 白色）。
fn flatten_on_white(image: &DynamicImage) -> RgbImage {
    let rgba = image.to_rgba8();
    let mut out = RgbImage::new(rgba.width(), rgba.height());
    for (x, y, pixel) in rgba.enumerate_pixels() {
        let alpha = u32::from(pixel[3]);
        let mix = |c: u8| ((u32::from(c) * alpha + 255 * (255 - alpha)) / 255) as u8;
        out.put_pixel(
            x,
            y,
            image::Rgb([mix(pixel[0]), mix(pixel[1]), mix(pixel[2])]),
        );
    }
    out
}

/// bridgePreview.ts `encodeJpeg`：长边 ≤ `max`，超预算先降质量、再缩边长；解不开或缩到最小仍超
/// 预算为 `None`。
fn encode(raw: &[u8], max: u32) -> Option<Value> {
    let decoded = decode(raw)?;
    let longest = decoded.width().max(decoded.height());
    if longest == 0 {
        return None;
    }
    let mut side = max.min(longest);
    while side >= PREVIEW_MIN {
        let scaled = if side == longest {
            decoded.clone()
        } else {
            decoded.resize(side, side, FilterType::Triangle)
        };
        let flat = flatten_on_white(&scaled);
        for quality in QUALITIES {
            let mut jpeg = Vec::new();
            JpegEncoder::new_with_quality(&mut jpeg, quality)
                .encode_image(&flat)
                .ok()?;
            let data = base64::engine::general_purpose::STANDARD.encode(&jpeg);
            if data.len() <= PREVIEW_MAX_BASE64 {
                let (width, height) = flat.dimensions();
                return Some(json!({
                    "mime": "image/jpeg", "data": data, "width": width, "height": height,
                }));
            }
        }
        side = (f64::from(side) * SHRINK).floor() as u32;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markers_are_found_by_position_and_directories_are_not_images() {
        let content = "<file:f1|a.png|/x/a.png> and <file:f2|docs|/x/docs|directory>";
        assert_eq!(
            marker_at(content, 0),
            Some(("a.png".into(), "/x/a.png".into(), false))
        );
        assert_eq!(
            marker_at(content, 1),
            Some(("docs".into(), "/x/docs".into(), true))
        );
        assert_eq!(marker_at(content, 2), None);
        assert!(is_image("A.PNG", false));
        assert!(!is_image("docs", true));
        assert!(!is_image("notes.txt", false));
    }

    #[test]
    fn max_and_index_follow_the_phone_rules() {
        assert_eq!(clamp_max(None), PREVIEW_DEFAULT_MAX);
        assert_eq!(clamp_max(Some(&json!(10))), PREVIEW_MIN);
        assert_eq!(clamp_max(Some(&json!(5000))), PREVIEW_MAX);
        assert_eq!(clamp_max(Some(&json!(900.4))), 900);
        assert_eq!(index_of(&json!({ "index": 1 })), Some(Some(1)));
        assert_eq!(index_of(&json!({ "index": -1 })), Some(None));
        assert_eq!(index_of(&json!({ "index": 1.5 })), None);
        assert_eq!(index_of(&json!({})), None);
    }

    #[test]
    fn encodes_a_png_into_a_jpeg_within_max() {
        let mut png = Vec::new();
        let image = DynamicImage::ImageRgba8(image::RgbaImage::new(300, 150));
        image
            .write_to(&mut Cursor::new(&mut png), image::ImageOutputFormat::Png)
            .expect("png encodes");
        let preview = encode(&png, 100).expect("preview");
        assert_eq!(preview["mime"], "image/jpeg");
        assert_eq!(preview["width"], 100);
        assert_eq!(preview["height"], 50);
        assert!(encode(b"not an image", 100).is_none());
    }
}
