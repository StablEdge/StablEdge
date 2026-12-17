//! 缩略图的纯计算部分：从包里取图标、解码、缩放成预乘 alpha 的 BGRA。不碰 GDI，方便单测。

use crate::constants::{BYTES_PER_PIXEL, DECODE_LIMIT_BYTES, MAX_DECODE_EDGE, MAX_THUMBNAIL_EDGE};
use stabledge_theme_peek::{peek, ImageChoice};
use std::io::{Read, Seek};

/// 自顶向下、预乘 alpha 的 BGRA 像素，`bgra.len() == width * height * 4`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pixels {
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThumbnailError {
    /// 不是主题包，或 theme-peek 读不出摘要。
    Package,
    /// 包里没有可用的 icon.png / preview.png。
    NoImage,
    /// 宽或高超过解码上限。
    TooLarge,
    /// PNG 数据损坏或格式不支持。
    Decode,
    /// 请求的尺寸为 0。
    BadSize,
}

/// 从包里取图标（没有就取预览图），解码并缩到最长边不超过 `min(cx, 1024)`。
pub fn thumbnail_pixels<R: Read + Seek>(reader: R, cx: u32) -> Result<Pixels, ThumbnailError> {
    let edge = target_edge(cx)?;
    let peeked = peek(reader, ImageChoice::IconFirst).map_err(|_| ThumbnailError::Package)?;
    let image = peeked.image.ok_or(ThumbnailError::NoImage)?;
    // 先按 IHDR 判尺寸再解码：分配失败在 Rust 里是 abort，catch_unwind 接不住。
    if exceeds_decode_limit(image.width, image.height) {
        return Err(ThumbnailError::TooLarge);
    }
    let source = decode(&image.png)?;
    Ok(fit(&source, edge))
}

pub fn target_edge(cx: u32) -> Result<u32, ThumbnailError> {
    if cx == 0 {
        return Err(ThumbnailError::BadSize);
    }
    Ok(cx.min(MAX_THUMBNAIL_EDGE))
}

fn exceeds_decode_limit(width: u32, height: u32) -> bool {
    width > MAX_DECODE_EDGE || height > MAX_DECODE_EDGE
}

pub fn decode(png_bytes: &[u8]) -> Result<Pixels, ThumbnailError> {
    let mut decoder = png::Decoder::new_with_limits(
        png_bytes,
        png::Limits {
            bytes: DECODE_LIMIT_BYTES,
        },
    );
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let header = decoder
        .read_header_info()
        .map_err(|_| ThumbnailError::Decode)?;
    let (width, height) = (header.width, header.height);
    if exceeds_decode_limit(width, height) {
        return Err(ThumbnailError::TooLarge);
    }
    let mut reader = decoder.read_info().map_err(|_| ThumbnailError::Decode)?;
    let mut buffer = vec![0; reader.output_buffer_size()];
    let frame = reader
        .next_frame(&mut buffer)
        .map_err(|_| ThumbnailError::Decode)?;
    if frame.bit_depth != png::BitDepth::Eight || frame.color_type == png::ColorType::Indexed {
        return Err(ThumbnailError::Decode);
    }
    let channels = frame.color_type.samples();
    let bgra = premultiplied_bgra(&buffer, &frame, channels)?;
    Ok(Pixels {
        width: frame.width,
        height: frame.height,
        bgra,
    })
}

fn premultiplied_bgra(
    buffer: &[u8],
    frame: &png::OutputInfo,
    channels: usize,
) -> Result<Vec<u8>, ThumbnailError> {
    let width = usize::try_from(frame.width).map_err(|_| ThumbnailError::Decode)?;
    let height = usize::try_from(frame.height).map_err(|_| ThumbnailError::Decode)?;
    let row_bytes = width.checked_mul(channels).ok_or(ThumbnailError::Decode)?;
    if frame.line_size == 0 || row_bytes > frame.line_size {
        return Err(ThumbnailError::Decode);
    }
    let mut out = Vec::with_capacity(width * height * BYTES_PER_PIXEL);
    for row in buffer.chunks(frame.line_size).take(height) {
        let row = row.get(..row_bytes).ok_or(ThumbnailError::Decode)?;
        for sample in row.chunks_exact(channels) {
            let (red, green, blue, alpha) = match *sample {
                [luma] => (luma, luma, luma, u8::MAX),
                [luma, alpha] => (luma, luma, luma, alpha),
                [red, green, blue] => (red, green, blue, u8::MAX),
                [red, green, blue, alpha] => (red, green, blue, alpha),
                _ => return Err(ThumbnailError::Decode),
            };
            out.extend_from_slice(&[
                premultiply(blue, alpha),
                premultiply(green, alpha),
                premultiply(red, alpha),
                alpha,
            ]);
        }
    }
    if out.len() != width * height * BYTES_PER_PIXEL {
        return Err(ThumbnailError::Decode);
    }
    Ok(out)
}

/// `WTSAT_ARGB` 要求预乘 alpha，否则半透明边缘会发白。
fn premultiply(channel: u8, alpha: u8) -> u8 {
    let full = u16::from(u8::MAX);
    let value = (u16::from(channel) * u16::from(alpha) + full / 2) / full;
    u8::try_from(value).unwrap_or(u8::MAX)
}

/// 最长边超过 `edge` 才缩小，不放大（资源管理器自己会放大小图）；保持宽高比。
pub fn fit_size(width: u32, height: u32, edge: u32) -> (u32, u32) {
    let longest = width.max(height);
    if longest <= edge || longest == 0 {
        return (width, height);
    }
    let scale = |side: u32| {
        let scaled = u64::from(side) * u64::from(edge) / u64::from(longest);
        u32::try_from(scaled).unwrap_or(edge).max(1)
    };
    (scale(width), scale(height))
}

pub fn fit(source: &Pixels, edge: u32) -> Pixels {
    let (width, height) = fit_size(source.width, source.height, edge);
    if (width, height) == (source.width, source.height) {
        return source.clone();
    }
    box_downscale(source, width, height)
}

/// 源像素区间 `[start, end)`：目标第 `index` 个像素覆盖的那一段，至少一个像素。
fn span(index: usize, target: usize, source: usize) -> (usize, usize) {
    let start = index * source / target;
    let end = ((index + 1) * source / target).max(start + 1).min(source);
    (start, end)
}

/// 盒式滤波：在预乘空间里取平均，透明像素不会把颜色带黑。
fn box_downscale(source: &Pixels, width: u32, height: u32) -> Pixels {
    let (source_width, source_height) = (source.width as usize, source.height as usize);
    let (target_width, target_height) = (width as usize, height as usize);
    let stride = source_width * BYTES_PER_PIXEL;
    let mut bgra = Vec::with_capacity(target_width * target_height * BYTES_PER_PIXEL);
    for target_y in 0..target_height {
        let (y_start, y_end) = span(target_y, target_height, source_height);
        for target_x in 0..target_width {
            let (x_start, x_end) = span(target_x, target_width, source_width);
            let mut sum = [0u64; BYTES_PER_PIXEL];
            let mut count = 0u64;
            for y in y_start..y_end {
                let row_start = y * stride;
                let pixels = source
                    .bgra
                    .get(row_start + x_start * BYTES_PER_PIXEL..row_start + x_end * BYTES_PER_PIXEL)
                    .unwrap_or_default();
                for pixel in pixels.chunks_exact(BYTES_PER_PIXEL) {
                    for (total, value) in sum.iter_mut().zip(pixel) {
                        *total += u64::from(*value);
                    }
                    count += 1;
                }
            }
            let count = count.max(1);
            bgra.extend(
                sum.iter()
                    .map(|total| u8::try_from((total + count / 2) / count).unwrap_or(u8::MAX)),
            );
        }
    }
    Pixels {
        width,
        height,
        bgra,
    }
}
