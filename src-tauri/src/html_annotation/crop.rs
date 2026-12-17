//! 截图裁切与压缩：把主 WebView 整页快照裁成注释元素那一块，缩到长边上限再编 JPEG。
//!
//! 坐标约定：前端给的是主窗口视口内的 CSS 像素（`getBoundingClientRect` 叠加 iframe
//! 偏移），外加 `window.innerWidth`。快照 PNG 是设备像素，缩放比按 `png 宽 / 视口宽`
//! 现算，这样高 DPI 与页面缩放（Ctrl +/-）都不用前端再换算。

use super::generated_contract::{HTML_ANNOTATION_SHOT_MAX_BYTES, HTML_ANNOTATION_SHOT_MAX_EDGE_PX};
use image::{imageops::FilterType, DynamicImage, GenericImageView};

/// 前端没给质量时的 JPEG 质量。
pub const DEFAULT_JPEG_QUALITY: u8 = 82;
/// 允许的 JPEG 质量区间；前端超限重试会把质量压低，但不低于下限。
pub const MIN_JPEG_QUALITY: u8 = 30;
pub const MAX_JPEG_QUALITY: u8 = 95;
/// 元素四周多截一点，给模型看到上下文（CSS 像素）。
pub const CROP_PADDING_CSS_PX: f64 = 8.0;

/// 视口 CSS 像素下的截图区域。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CssRegion {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub viewport_width: f64,
}

/// 快照 PNG 上的像素矩形。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PixelRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// 裁切 / 编码失败的原因，命令层按变体映射错误码。
#[derive(Debug, PartialEq, Eq)]
pub enum CropError {
    InvalidRegion(&'static str),
    Decode(String),
    Encode(String),
    TooLarge { actual: usize },
}

/// 把 CSS 区域换算成快照上的像素矩形：加边距、按缩放比放大、夹到画面内。
pub fn pixel_rect(
    region: CssRegion,
    image_width: u32,
    image_height: u32,
) -> Result<PixelRect, CropError> {
    let finite = [
        region.x,
        region.y,
        region.width,
        region.height,
        region.viewport_width,
    ]
    .iter()
    .all(|value| value.is_finite());
    if !finite {
        return Err(CropError::InvalidRegion("non-finite region"));
    }
    if region.viewport_width <= 0.0 || region.width <= 0.0 || region.height <= 0.0 {
        return Err(CropError::InvalidRegion("non-positive size"));
    }
    if image_width == 0 || image_height == 0 {
        return Err(CropError::InvalidRegion("empty capture"));
    }
    let scale = f64::from(image_width) / region.viewport_width;
    let left = ((region.x - CROP_PADDING_CSS_PX) * scale).floor().max(0.0);
    let top = ((region.y - CROP_PADDING_CSS_PX) * scale).floor().max(0.0);
    let right = ((region.x + region.width + CROP_PADDING_CSS_PX) * scale)
        .ceil()
        .min(f64::from(image_width));
    let bottom = ((region.y + region.height + CROP_PADDING_CSS_PX) * scale)
        .ceil()
        .min(f64::from(image_height));
    if right - left < 1.0 || bottom - top < 1.0 {
        return Err(CropError::InvalidRegion("region outside capture"));
    }
    // 值已夹在 [0, image 尺寸] 内，转 u32 不会截断。
    Ok(PixelRect {
        x: left as u32,
        y: top as u32,
        width: (right - left) as u32,
        height: (bottom - top) as u32,
    })
}

/// 长边超过上限时等比缩小后的尺寸；不放大。
pub fn fit_within(width: u32, height: u32, max_edge: u32) -> (u32, u32) {
    let longest = width.max(height);
    if longest <= max_edge || longest == 0 {
        return (width, height);
    }
    let ratio = f64::from(max_edge) / f64::from(longest);
    let scaled = |value: u32| ((f64::from(value) * ratio).round() as u32).max(1);
    (scaled(width), scaled(height))
}

/// 前端给的质量夹到允许区间；缺省用默认质量。
pub fn effective_quality(quality: Option<u8>) -> u8 {
    quality
        .unwrap_or(DEFAULT_JPEG_QUALITY)
        .clamp(MIN_JPEG_QUALITY, MAX_JPEG_QUALITY)
}

/// 整页 PNG → 裁切 → 缩放 → JPEG；超过单张上限返回 `TooLarge`。
pub fn crop_to_jpeg(png: &[u8], region: CssRegion, quality: u8) -> Result<Vec<u8>, CropError> {
    let image = image::load_from_memory_with_format(png, image::ImageFormat::Png)
        .map_err(|error| CropError::Decode(error.to_string()))?;
    let (image_width, image_height) = image.dimensions();
    let rect = pixel_rect(region, image_width, image_height)?;
    let cropped = image.crop_imm(rect.x, rect.y, rect.width, rect.height);
    // 常量 1600 远小于 u32 上限。
    let max_edge = HTML_ANNOTATION_SHOT_MAX_EDGE_PX as u32;
    let (width, height) = fit_within(rect.width, rect.height, max_edge);
    let resized = if (width, height) == (rect.width, rect.height) {
        cropped
    } else {
        cropped.resize_exact(width, height, FilterType::Triangle)
    };
    let jpeg = encode(&resized, quality)?;
    if jpeg.len() > HTML_ANNOTATION_SHOT_MAX_BYTES {
        return Err(CropError::TooLarge { actual: jpeg.len() });
    }
    Ok(jpeg)
}

fn encode(image: &DynamicImage, quality: u8) -> Result<Vec<u8>, CropError> {
    // JPEG 不支持透明通道，先压成 RGB。
    let rgb = DynamicImage::ImageRgb8(image.to_rgb8());
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality)
        .encode_image(&rgb)
        .map_err(|error| CropError::Encode(error.to_string()))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn region(x: f64, y: f64, width: f64, height: f64, viewport_width: f64) -> CssRegion {
        CssRegion {
            x,
            y,
            width,
            height,
            viewport_width,
        }
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        let image = DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(
            width,
            height,
            image::Rgba([200, 100, 50, 255]),
        ));
        let mut out = std::io::Cursor::new(Vec::new());
        image.write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn pixel_rect_scales_by_device_ratio() {
        // 视口 1000 CSS px、快照 1500 px：缩放 1.5（高 DPI 或页面放大）。
        let rect = pixel_rect(region(100.0, 50.0, 200.0, 100.0, 1000.0), 1500, 900).unwrap();
        assert_eq!(
            rect,
            PixelRect {
                x: 138,
                y: 63,
                width: 324,
                height: 174
            }
        );
    }

    #[test]
    fn pixel_rect_clamps_to_capture_bounds() {
        let rect = pixel_rect(region(-50.0, -50.0, 2000.0, 2000.0, 1000.0), 1000, 600).unwrap();
        assert_eq!(
            rect,
            PixelRect {
                x: 0,
                y: 0,
                width: 1000,
                height: 600
            }
        );
    }

    #[test]
    fn pixel_rect_rejects_invalid_regions() {
        let cases = [
            region(0.0, 0.0, 0.0, 10.0, 1000.0),
            region(0.0, 0.0, 10.0, 10.0, 0.0),
            region(f64::NAN, 0.0, 10.0, 10.0, 1000.0),
            region(5000.0, 5000.0, 10.0, 10.0, 1000.0),
        ];
        for case in cases {
            assert!(matches!(
                pixel_rect(case, 1000, 600),
                Err(CropError::InvalidRegion(_))
            ));
        }
    }

    #[test]
    fn fit_within_keeps_aspect_and_never_upscales() {
        assert_eq!(fit_within(3200, 800, 1600), (1600, 400));
        assert_eq!(fit_within(800, 3200, 1600), (400, 1600));
        assert_eq!(fit_within(300, 200, 1600), (300, 200));
    }

    #[test]
    fn effective_quality_clamps_and_defaults() {
        assert_eq!(effective_quality(None), DEFAULT_JPEG_QUALITY);
        assert_eq!(effective_quality(Some(5)), MIN_JPEG_QUALITY);
        assert_eq!(effective_quality(Some(100)), MAX_JPEG_QUALITY);
    }

    #[test]
    fn crop_to_jpeg_outputs_jpeg_within_edge_limit() {
        let jpeg =
            crop_to_jpeg(&png(400, 300), region(10.0, 10.0, 100.0, 80.0, 400.0), 80).unwrap();
        assert_eq!(
            image::guess_format(&jpeg).unwrap(),
            image::ImageFormat::Jpeg
        );
        let decoded = image::load_from_memory(&jpeg).unwrap();
        assert_eq!(decoded.dimensions(), (116, 96));
    }

    #[test]
    fn crop_to_jpeg_rejects_non_png() {
        let result = crop_to_jpeg(b"not a png", region(0.0, 0.0, 10.0, 10.0, 100.0), 80);
        assert!(matches!(result, Err(CropError::Decode(_))));
    }
}
