//! 图片解码与重编码（方案 3.3）：限尺寸、限内存解码，缩到上限内再编码，顺带去掉 EXIF
//! 等元数据。带透明通道的出 PNG，其余出 JPEG（质量 85）。图标类一律出 PNG。

use super::codes;
use super::constants::{
    BACKGROUND_MAX_EDGE, ICON_PNG_MAX_EDGE, IMAGE_DECODE_MAX_ALLOC, JPEG_QUALITY,
    MAX_IMAGE_DIMENSION, PREVIEW_MAX_HEIGHT, PREVIEW_MAX_WIDTH, THEME_ICON_MAX_EDGE,
    WINDOW_ICON_EDGE,
};
use super::entry_names::{EXT_JPG, EXT_PNG};
use super::error::{ThemeError, ThemeResult};
use super::report::ThemeAssetKind;
use super::sniff::Sniffed;
use image::imageops::FilterType;
use image::{DynamicImage, ImageFormat, ImageOutputFormat};
use std::io::Cursor;

const PNG_MIME: &str = "image/png";
const JPEG_MIME: &str = "image/jpeg";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reencoded {
    pub bytes: Vec<u8>,
    pub ext: &'static str,
    pub mime: &'static str,
}

fn invalid(name: &str, reason: &str) -> ThemeError {
    ThemeError::new(
        codes::IMAGE_INVALID,
        format!("图片 {name} 不合法：{reason}"),
    )
}

fn decode(raw: &[u8], sniffed: Sniffed, name: &str) -> ThemeResult<DynamicImage> {
    let format = match sniffed {
        Sniffed::Png => ImageFormat::Png,
        Sniffed::Jpeg => ImageFormat::Jpeg,
        _ => return Err(invalid(name, "只收 PNG / JPEG")),
    };
    let mut reader = image::io::Reader::with_format(Cursor::new(raw), format);
    let mut limits = image::io::Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_DIMENSION);
    limits.max_image_height = Some(MAX_IMAGE_DIMENSION);
    limits.max_alloc = Some(IMAGE_DECODE_MAX_ALLOC);
    reader.limits(limits);
    reader
        .decode()
        .map_err(|_| invalid(name, "解码失败或尺寸超过 8192×8192"))
}

fn has_transparency(image: &DynamicImage) -> bool {
    image.color().has_alpha() && image.to_rgba8().pixels().any(|p| p.0[3] < u8::MAX)
}

fn encode_png(image: &DynamicImage, name: &str) -> ThemeResult<Reencoded> {
    let mut bytes = Vec::new();
    image
        .write_to(&mut Cursor::new(&mut bytes), ImageOutputFormat::Png)
        .map_err(|_| invalid(name, "PNG 编码失败"))?;
    Ok(Reencoded {
        bytes,
        ext: EXT_PNG,
        mime: PNG_MIME,
    })
}

fn encode_photo(image: &DynamicImage, name: &str) -> ThemeResult<Reencoded> {
    if has_transparency(image) {
        return encode_png(image, name);
    }
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, JPEG_QUALITY)
        .encode_image(&image.to_rgb8())
        .map_err(|_| invalid(name, "JPEG 编码失败"))?;
    Ok(Reencoded {
        bytes,
        ext: EXT_JPG,
        mime: JPEG_MIME,
    })
}

/// 等比缩到 `max_w × max_h` 以内；本来就在以内不动。
fn fit_within(image: DynamicImage, max_w: u32, max_h: u32) -> DynamicImage {
    if image.width() <= max_w && image.height() <= max_h {
        return image;
    }
    image.resize(max_w, max_h, FilterType::Lanczos3)
}

fn require_square(image: &DynamicImage, name: &str) -> ThemeResult<()> {
    if image.width() == image.height() {
        Ok(())
    } else {
        Err(invalid(name, "必须是正方形"))
    }
}

/// 按资源类别重编码。字体、视频、SVG 不走这里。
pub fn reencode(
    raw: &[u8],
    sniffed: Sniffed,
    kind: ThemeAssetKind,
    name: &str,
) -> ThemeResult<Reencoded> {
    let image = decode(raw, sniffed, name)?;
    match kind {
        ThemeAssetKind::Background => encode_photo(
            &fit_within(image, BACKGROUND_MAX_EDGE, BACKGROUND_MAX_EDGE),
            name,
        ),
        // 预览图固定叫 `preview.png`，导出再导入时文件头要对得上，所以总是出 PNG。
        ThemeAssetKind::Preview => encode_png(
            &fit_within(image, PREVIEW_MAX_WIDTH, PREVIEW_MAX_HEIGHT),
            name,
        ),
        ThemeAssetKind::ThemeIcon => {
            require_square(&image, name)?;
            if image.width() > THEME_ICON_MAX_EDGE {
                return Err(invalid(name, "主题图标不能大于 512×512"));
            }
            encode_png(&image, name)
        }
        ThemeAssetKind::WindowIcon => {
            require_square(&image, name)?;
            encode_png(&fit_within(image, WINDOW_ICON_EDGE, WINDOW_ICON_EDGE), name)
        }
        ThemeAssetKind::Icon => {
            if image.width() > ICON_PNG_MAX_EDGE || image.height() > ICON_PNG_MAX_EDGE {
                return Err(invalid(name, "PNG 图标不能大于 256×256"));
            }
            encode_png(&image, name)
        }
        ThemeAssetKind::Font | ThemeAssetKind::Video => Err(invalid(name, "不是图片资源")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(width: u32, height: u32, alpha: u8) -> Vec<u8> {
        let image = image::RgbaImage::from_pixel(width, height, image::Rgba([10, 20, 30, alpha]));
        let mut bytes = Vec::new();
        DynamicImage::ImageRgba8(image)
            .write_to(&mut Cursor::new(&mut bytes), ImageOutputFormat::Png)
            .unwrap();
        bytes
    }

    #[test]
    fn opaque_background_becomes_jpeg_and_is_shrunk() {
        let raw = png(BACKGROUND_MAX_EDGE + 40, 10, u8::MAX);
        let out = reencode(&raw, Sniffed::Png, ThemeAssetKind::Background, "a").unwrap();
        assert_eq!(out.ext, EXT_JPG);
        let decoded = image::load_from_memory(&out.bytes).unwrap();
        assert!(decoded.width() <= BACKGROUND_MAX_EDGE);
    }

    #[test]
    fn transparent_background_stays_png() {
        let out = reencode(&png(4, 4, 0), Sniffed::Png, ThemeAssetKind::Background, "a").unwrap();
        assert_eq!(out.ext, EXT_PNG);
    }

    #[test]
    fn icons_reject_wrong_shape_or_size_and_garbage() {
        let not_square = png(10, 12, u8::MAX);
        let error =
            reencode(&not_square, Sniffed::Png, ThemeAssetKind::ThemeIcon, "a").unwrap_err();
        assert_eq!(error.code, codes::IMAGE_INVALID);
        let big = png(ICON_PNG_MAX_EDGE + 1, 1, u8::MAX);
        assert!(reencode(&big, Sniffed::Png, ThemeAssetKind::Icon, "a").is_err());
        assert!(reencode(
            b"\x89PNG\r\n\x1a\nbroken",
            Sniffed::Png,
            ThemeAssetKind::Icon,
            "a"
        )
        .is_err());
        let window = reencode(
            &png(512, 512, u8::MAX),
            Sniffed::Png,
            ThemeAssetKind::WindowIcon,
            "a",
        )
        .unwrap();
        assert_eq!(
            image::load_from_memory(&window.bytes).unwrap().width(),
            WINDOW_ICON_EDGE
        );
    }
}
