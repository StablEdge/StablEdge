//! 截图统一落盘为 JPEG。
//!
//! 桌面 / 页面截图主要是界面与文字，质量 85 肉眼与模型识别都无明显损失，体积通常只有 PNG
//! 的几分之一：落盘、图片注入前的再压缩、渠道外发都更省。JPEG 没有透明通道，先转 RGB。

pub const SCREENSHOT_EXTENSION: &str = "jpg";
const SCREENSHOT_JPEG_QUALITY: u8 = 85;

pub fn encode_jpeg(image: &image::DynamicImage) -> Result<Vec<u8>, String> {
    let rgb = image.to_rgb8();
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, SCREENSHOT_JPEG_QUALITY)
        .encode_image(&rgb)
        .map_err(|e| format!("encode screenshot jpeg failed: {e}"))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_rgba_as_jpeg() {
        let rgba = image::RgbaImage::from_pixel(16, 16, image::Rgba([10, 20, 30, 0]));
        let bytes = encode_jpeg(&image::DynamicImage::ImageRgba8(rgba)).unwrap();
        assert_eq!(
            image::guess_format(&bytes).unwrap(),
            image::ImageFormat::Jpeg
        );
    }
}
