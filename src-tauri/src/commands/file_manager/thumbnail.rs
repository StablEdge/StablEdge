//! 图片缩略图：输入框 chip、气泡图片、工具图片网格共用的小图 Data URL。
//!
//! 旧实现把整张原图（≤10 MB）base64 后原样回传，4K 截图要在 IPC 上搬十几 MB 字符串，
//! 每次气泡挂载都再来一遍。现在只回长边 ≤ [`THUMBNAIL_MAX_EDGE`] 的小图：不透明图出 JPEG，
//! 带透明的出 PNG（过大时铺白底转 JPEG）。
//!
//! 只解 png / jpeg：先按扩展名分流，解码前再按内容核一次格式（`image` 开了 webp 解码给壁纸
//! 垫底用，缩略图不用）；gif / webp / bmp / svg / ico 不解码，原文件不超过
//! [`THUMBNAIL_PASSTHROUGH_MAX_BYTES`] 时原样回传（svg 保持矢量、gif 保持动画），否则返回空串。
//! 所有失败都返回空串，调用方按“没有缩略图”降级显示图标。

use super::manifest::{guess_mime, is_preview_image_ext};
use base64::Engine;
use std::io::Cursor;
use std::path::Path;

/// 缩略图长边上限（像素）。对话里单张图按缩略图原尺寸显示（高度上限 480 CSS px），
/// 前端 `toolImageLayout.ts` 的 `TOOL_IMAGE_THUMB_EDGE_REM` 与这里一致。
pub(super) const THUMBNAIL_MAX_EDGE: u32 = 512;
/// 参与解码的原文件上限；更大的文件不读，直接返回空串。
/// 与生图结果上限（sidecar `creative_image.MAX_RESULT_BYTES`，20 MiB）对齐：原先 10 MB
/// 时 4K 生图 PNG 拿不到缩略图（0045）。解压炸弹仍由 [`THUMBNAIL_DECODE_MAX_ALLOC`] 挡住。
pub(super) const THUMBNAIL_SOURCE_MAX_BYTES: u64 = 20 * 1024 * 1024;
/// 不解码的格式（svg / gif / webp …）原样回传的上限。
pub(super) const THUMBNAIL_PASSTHROUGH_MAX_BYTES: u64 = 1024 * 1024;
/// 透明 PNG 缩略图超过这个体积就铺白底转 JPEG（噪点类透明图 PNG 压不下来）。
const THUMBNAIL_PNG_MAX_BYTES: usize = 100 * 1024;
/// 解码时允许的最大边长，挡住伪造头部声明的超大尺寸。
const THUMBNAIL_DECODE_MAX_DIMENSION: u32 = 16_384;
/// 解码缓冲区的内存上限，挡住解压炸弹：10 MB 内的 PNG 可以声明 16384×16000 这类尺寸，
/// image 默认上限 512 MB 仍会真去分配几百 MB。128 MiB = 134_217_728 B，够解 8K RGBA8
/// （7680×4320×4 = 132_710_400 B）；超出时 image 在分配像素缓冲区之前就报
/// `InsufficientMemory`，按“解不开”返回空串。
pub(super) const THUMBNAIL_DECODE_MAX_ALLOC: u64 = 128 * 1024 * 1024;
const THUMBNAIL_JPEG_QUALITY: u8 = 80;
const JPEG_MIME: &str = "image/jpeg";
const PNG_MIME: &str = "image/png";

/// 生成图片缩略图的 Data URL；非图片 / 读失败 / 过大 / 解不开都返回空串（best-effort，不报错）。
///
/// 同步实现：解码 4K 图要上百毫秒，async 调用方必须放进 `spawn_blocking`。
pub(super) fn make_thumbnail_data_url(path: &Path, name: &str) -> String {
    if !is_preview_image_ext(name) {
        return String::new();
    }
    let Ok(meta) = std::fs::metadata(path) else {
        return String::new();
    };
    if !meta.is_file() || meta.len() > THUMBNAIL_SOURCE_MAX_BYTES {
        return String::new();
    }
    let mime = guess_mime(name);
    if mime != PNG_MIME && mime != JPEG_MIME {
        return passthrough(path, mime, meta.len());
    }
    let Ok(raw) = std::fs::read(path) else {
        return String::new();
    };
    match encode_thumbnail(&raw) {
        Some((out_mime, bytes)) => data_url(out_mime, &bytes),
        None => String::new(),
    }
}

fn passthrough(path: &Path, mime: &str, len: u64) -> String {
    if len > THUMBNAIL_PASSTHROUGH_MAX_BYTES {
        return String::new();
    }
    std::fs::read(path)
        .map(|raw| data_url(mime, &raw))
        .unwrap_or_default()
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    format!("data:{mime};base64,{b64}")
}

/// 解码 png / jpeg 并缩到长边 ≤ [`THUMBNAIL_MAX_EDGE`]；返回 `(mime, 编码后字节)`。
pub(super) fn encode_thumbnail(raw: &[u8]) -> Option<(&'static str, Vec<u8>)> {
    let decoded = decode_limited(raw).ok()?;
    let small = if decoded.width().max(decoded.height()) > THUMBNAIL_MAX_EDGE {
        decoded.thumbnail(THUMBNAIL_MAX_EDGE, THUMBNAIL_MAX_EDGE)
    } else {
        decoded
    };
    if has_transparency(&small) {
        let mut png = Vec::new();
        small
            .write_to(&mut Cursor::new(&mut png), image::ImageOutputFormat::Png)
            .ok()?;
        if png.len() <= THUMBNAIL_PNG_MAX_BYTES {
            return Some((PNG_MIME, png));
        }
    }
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, THUMBNAIL_JPEG_QUALITY)
        .encode_image(&flatten_on_white(&small))
        .ok()?;
    Some((JPEG_MIME, jpeg))
}

/// 按缩略图的尺寸 / 内存上限解码；超限返回 `ImageError::Limits`。
///
/// 内容不是 png / jpeg（例如扩展名为 .png 的 webp）返回 `ImageError::Unsupported`，不进解码器：
/// image 0.24 的 webp 解码器先解完整帧再查上限，画布与码流尺寸对不上还会 panic。
fn decode_limited(raw: &[u8]) -> image::ImageResult<image::DynamicImage> {
    let format = image::guess_format(raw)?;
    if !matches!(format, image::ImageFormat::Png | image::ImageFormat::Jpeg) {
        let hint = image::error::ImageFormatHint::Exact(format);
        return Err(image::ImageError::Unsupported(hint.into()));
    }
    let mut reader = image::io::Reader::with_format(Cursor::new(raw), format);
    let mut limits = image::io::Limits::default();
    limits.max_image_width = Some(THUMBNAIL_DECODE_MAX_DIMENSION);
    limits.max_image_height = Some(THUMBNAIL_DECODE_MAX_DIMENSION);
    limits.max_alloc = Some(THUMBNAIL_DECODE_MAX_ALLOC);
    reader.limits(limits);
    reader.decode()
}

/// 浏览器剪贴板给的截图多是 RGBA PNG 但全不透明：按像素判断，而不是只看颜色类型。
fn has_transparency(image: &image::DynamicImage) -> bool {
    image.color().has_alpha() && image.to_rgba8().pixels().any(|p| p.0[3] < u8::MAX)
}

/// JPEG 没有透明通道：透明像素铺白底，透明截图不会变黑。
fn flatten_on_white(image: &image::DynamicImage) -> image::RgbImage {
    if !image.color().has_alpha() {
        return image.to_rgb8();
    }
    let rgba = image.to_rgba8();
    image::RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
        let [r, g, b, a] = rgba.get_pixel(x, y).0;
        let (alpha, max) = (u32::from(a), u32::from(u8::MAX));
        let blend = |c: u8| ((u32::from(c) * alpha + max * (max - alpha)) / max) as u8;
        image::Rgb([blend(r), blend(g), blend(b)])
    })
}

#[cfg(test)]
#[path = "thumbnail_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "thumbnail_webp_tests.rs"]
mod webp_tests;
