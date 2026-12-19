//! 壁纸原图 → 缩小、模糊后的 JPEG Data URL（纯逻辑，各平台都能单测）。
//!
//! 只启用了 `image` 的 png / jpeg / webp（纯 Rust 解码，不链系统 libwebp）；jxl / avif 等
//! 格式按 `format_unsupported` 返回。webp 解码前先过 [`webp_header::check`]，动画只取第一帧。
//! 同步实现，调用方放进阻塞线程池。

use std::io::Cursor;

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::io::{Limits, Reader};
use image::{DynamicImage, ImageFormat};

use super::constants::{
    reason, BLUR_SIGMA_MIN, BLUR_SIGMA_PER_EDGE, DATA_URL_PREFIX, DECODE_MAX_ALLOC,
    DECODE_MAX_DIMENSION, OUTPUT_JPEG_QUALITY, OUTPUT_MAX_EDGE,
};
use super::webp_header;

/// 失败时返回原因码。
pub fn render_data_url(raw: &[u8]) -> Result<String, &'static str> {
    let jpeg = render_jpeg(raw)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(jpeg);
    Ok(format!("{DATA_URL_PREFIX}{encoded}"))
}

/// 解码 → 长边缩到 [`OUTPUT_MAX_EDGE`] 以内 → 高斯模糊 → JPEG。
pub fn render_jpeg(raw: &[u8]) -> Result<Vec<u8>, &'static str> {
    let format = image::guess_format(raw).map_err(|_| reason::FORMAT_UNSUPPORTED)?;
    match format {
        ImageFormat::Png | ImageFormat::Jpeg => {}
        // webp 解码器先解完整帧才查上限，尺寸对不上还会 panic，所以先读头。
        ImageFormat::WebP => webp_header::check(raw)?,
        _ => return Err(reason::FORMAT_UNSUPPORTED),
    }
    let decoded = decode_limited(raw, format).map_err(|_| reason::DECODE_FAILED)?;
    let small = if decoded.width().max(decoded.height()) > OUTPUT_MAX_EDGE {
        decoded.thumbnail(OUTPUT_MAX_EDGE, OUTPUT_MAX_EDGE)
    } else {
        decoded
    };
    // 壁纸铺在窗口最底层，必须不透明：带透明通道的图直接丢掉 alpha。
    let rgb = small.to_rgb8();
    let long_edge = rgb.width().max(rgb.height());
    let blurred = image::imageops::blur(&rgb, blur_sigma(long_edge));
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, OUTPUT_JPEG_QUALITY)
        .encode_image(&blurred)
        .map_err(|_| reason::ENCODE_FAILED)?;
    Ok(jpeg)
}

fn blur_sigma(long_edge: u32) -> f32 {
    // 长边不超过 OUTPUT_MAX_EDGE（256），转 f32 不丢精度。
    (long_edge as f32 * BLUR_SIGMA_PER_EDGE).max(BLUR_SIGMA_MIN)
}

/// 按尺寸 / 内存上限解码；超限返回 `ImageError::Limits`。
fn decode_limited(raw: &[u8], format: ImageFormat) -> image::ImageResult<DynamicImage> {
    let mut reader = Reader::with_format(Cursor::new(raw), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(DECODE_MAX_DIMENSION);
    limits.max_image_height = Some(DECODE_MAX_DIMENSION);
    limits.max_alloc = Some(DECODE_MAX_ALLOC);
    reader.limits(limits);
    reader.decode()
}

#[cfg(test)]
#[path = "render_tests.rs"]
mod tests;
