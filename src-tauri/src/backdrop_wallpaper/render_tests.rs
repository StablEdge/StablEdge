//! `render.rs` 的单元测试：内存里造图，验证缩小、模糊、编码与失败原因码。

use std::io::Cursor;

use image::{DynamicImage, ImageFormat, ImageOutputFormat, Rgb, RgbImage, Rgba, RgbaImage};

use super::*;

/// 输出体积上限：几十 KB 以内。
const MAX_OUTPUT_BYTES: usize = 64 * 1024;

fn encode(image: DynamicImage, format: ImageOutputFormat) -> Vec<u8> {
    let mut out = Vec::new();
    image
        .write_to(&mut Cursor::new(&mut out), format)
        .expect("encode fixture");
    out
}

/// 黑白相间的棋盘格：模糊前相邻像素反差最大。
fn checkerboard(width: u32, height: u32) -> RgbaImage {
    RgbaImage::from_fn(width, height, |x, y| {
        let on = (x / 8 + y / 8) % 2 == 0;
        let value = if on { u8::MAX } else { 0 };
        Rgba([value, value, value, u8::MAX])
    })
}

fn decode_output(jpeg: &[u8]) -> RgbImage {
    image::load_from_memory_with_format(jpeg, ImageFormat::Jpeg)
        .expect("output is a valid jpeg")
        .to_rgb8()
}

#[test]
fn shrinks_blurs_and_encodes_a_large_png() {
    let png = encode(
        DynamicImage::ImageRgba8(checkerboard(2048, 1024)),
        ImageOutputFormat::Png,
    );
    let jpeg = render_jpeg(&png).expect("render");
    assert!(jpeg.len() < MAX_OUTPUT_BYTES, "output {} bytes", jpeg.len());

    let output = decode_output(&jpeg);
    assert_eq!(output.dimensions(), (OUTPUT_MAX_EDGE, OUTPUT_MAX_EDGE / 2));
    // 模糊后棋盘格糊成一片灰：任意两个相邻像素都不会再是一黑一白。
    let max_step = output
        .enumerate_pixels()
        .filter(|(x, _, _)| *x + 1 < output.width())
        .map(|(x, y, pixel)| pixel.0[0].abs_diff(output.get_pixel(x + 1, y).0[0]))
        .max()
        .expect("pixels");
    assert!(
        max_step < 64,
        "neighbouring pixels still differ by {max_step}"
    );
}

#[test]
fn accepts_jpeg_input_and_keeps_small_images_small() {
    let source = DynamicImage::ImageRgb8(RgbImage::from_pixel(40, 30, Rgb([30, 90, 160])));
    let jpeg = render_jpeg(&encode(source, ImageOutputFormat::Jpeg(90))).expect("render");
    let output = decode_output(&jpeg);
    assert_eq!(output.dimensions(), (40, 30));
    let center = output.get_pixel(20, 15).0;
    assert!(center[2] > center[0], "colour survives: {center:?}");
}

#[test]
fn data_url_carries_the_jpeg_prefix() {
    let png = encode(
        DynamicImage::ImageRgba8(checkerboard(64, 64)),
        ImageOutputFormat::Png,
    );
    let url = render_data_url(&png).expect("render");
    assert!(url.starts_with("data:image/jpeg;base64,"));
    let body = &url["data:image/jpeg;base64,".len()..];
    assert!(body
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=')));
}

#[test]
fn reports_unsupported_formats_and_broken_files() {
    // RIFF....WEBP：认得出是 webp，但 VP8 码流只有 chunk 头、数据被截掉了。
    let webp = b"RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00";
    assert_eq!(render_jpeg(webp), Err(reason::DECODE_FAILED));
    // JPEG XL 裸码流签名，image 0.24 不认识。
    assert_eq!(
        render_jpeg(b"\xff\x0a\x00\x00"),
        Err(reason::FORMAT_UNSUPPORTED)
    );
    assert_eq!(
        render_jpeg(b"not an image"),
        Err(reason::FORMAT_UNSUPPORTED)
    );

    let png = encode(
        DynamicImage::ImageRgba8(checkerboard(64, 64)),
        ImageOutputFormat::Png,
    );
    assert_eq!(render_jpeg(&png[..64]), Err(reason::DECODE_FAILED));
}

// 以下 webp 夹具由本机 Pillow 13.0.0（libwebp 编码）生成，都是纯色小图。

/// 8×8 无损，单个 VP8L chunk，颜色 (200, 60, 20)。
const WEBP_LOSSLESS_8X8: &[u8] = &[
    0x52, 0x49, 0x46, 0x46, 0x1e, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
    0x11, 0x00, 0x00, 0x00, 0x2f, 0x07, 0xc0, 0x01, 0x00, 0x07, 0x50, 0x9e, 0x22, 0x97, 0xa2, 0xff,
    0x81, 0x88, 0xe8, 0x7f, 0x00, 0x00,
];

/// 16×8 有损，单个 VP8 chunk，颜色 (30, 90, 160)。
const WEBP_LOSSY_16X8: &[u8] = &[
    0x52, 0x49, 0x46, 0x46, 0x38, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    0x2c, 0x00, 0x00, 0x00, 0xd0, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x10, 0x00, 0x08, 0x00, 0x01, 0x40,
    0x26, 0x25, 0xa0, 0x02, 0x74, 0xba, 0x01, 0xf8, 0x00, 0x03, 0xb0, 0x00, 0xfe, 0xf1, 0xdc, 0x8f,
    0xfc, 0xe2, 0x58, 0xea, 0x77, 0x74, 0x1f, 0xff, 0xc8, 0x2f, 0x56, 0xf9, 0xb6, 0x34, 0x00, 0x00,
];

/// 8×8 有损带 alpha：VP8X + ALPH + VP8。颜色 (20, 160, 60)，左半边完全透明。
const WEBP_LOSSY_ALPHA_8X8: &[u8] = &[
    0x52, 0x49, 0x46, 0x46, 0x5e, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58,
    0x0a, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x07, 0x00, 0x00, 0x41, 0x4c,
    0x50, 0x48, 0x0b, 0x00, 0x00, 0x00, 0x01, 0x0f, 0x30, 0xff, 0x11, 0x11, 0xa2, 0xf0, 0x11, 0xfd,
    0x0f, 0x00, 0x56, 0x50, 0x38, 0x20, 0x2c, 0x00, 0x00, 0x00, 0x90, 0x01, 0x00, 0x9d, 0x01, 0x2a,
    0x08, 0x00, 0x08, 0x00, 0x01, 0x40, 0x26, 0x25, 0xa0, 0x02, 0x74, 0xba, 0x00, 0x03, 0x98, 0x00,
    0xfe, 0xeb, 0x8e, 0x5f, 0xf8, 0x0b, 0xa7, 0xba, 0x31, 0x6f, 0xff, 0x5e, 0x8f, 0xff, 0x3d, 0x1f,
    0xfe, 0x7a, 0x3f, 0xce, 0x00, 0x00,
];

/// 8×8 无损动画两帧：VP8X + ANIM + ANMF × 2，第一帧 (200, 60, 20)，第二帧 (20, 60, 200)。
const WEBP_ANIMATED_8X8: &[u8] = &[
    0x52, 0x49, 0x46, 0x46, 0x88, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58,
    0x0a, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x07, 0x00, 0x00, 0x41, 0x4e,
    0x49, 0x4d, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x41, 0x4e, 0x4d, 0x46,
    0x2a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x07, 0x00, 0x00,
    0x64, 0x00, 0x00, 0x02, 0x56, 0x50, 0x38, 0x4c, 0x11, 0x00, 0x00, 0x00, 0x2f, 0x07, 0xc0, 0x01,
    0x00, 0x07, 0x50, 0x9e, 0x22, 0x97, 0xa2, 0xff, 0x81, 0x88, 0xe8, 0x7f, 0x00, 0x00, 0x41, 0x4e,
    0x4d, 0x46, 0x2a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x07,
    0x00, 0x00, 0x64, 0x00, 0x00, 0x00, 0x56, 0x50, 0x38, 0x4c, 0x11, 0x00, 0x00, 0x00, 0x2f, 0x07,
    0xc0, 0x01, 0x00, 0x07, 0x50, 0x9e, 0x52, 0x14, 0xb9, 0xff, 0x81, 0x88, 0xe8, 0x7f, 0x00, 0x00,
];

/// 渲染成功，输出是合法 JPEG、体积与尺寸都在上限内。
fn render_webp(webp: &[u8]) -> RgbImage {
    let jpeg = render_jpeg(webp).expect("render webp");
    assert!(jpeg.len() < MAX_OUTPUT_BYTES, "output {} bytes", jpeg.len());
    let output = decode_output(&jpeg);
    assert!(output.width().max(output.height()) <= OUTPUT_MAX_EDGE);
    output
}

#[test]
fn renders_lossless_and_lossy_webp() {
    let lossless = render_webp(WEBP_LOSSLESS_8X8);
    assert_eq!(lossless.dimensions(), (8, 8));
    let pixel = lossless.get_pixel(4, 4).0;
    assert!(pixel[0] > pixel[2], "red survives: {pixel:?}");

    let lossy = render_webp(WEBP_LOSSY_16X8);
    assert_eq!(lossy.dimensions(), (16, 8));
    let pixel = lossy.get_pixel(8, 4).0;
    assert!(pixel[2] > pixel[0], "blue survives: {pixel:?}");
}

#[test]
fn drops_webp_alpha_and_keeps_only_the_first_animation_frame() {
    let alpha = render_webp(WEBP_LOSSY_ALPHA_8X8);
    assert_eq!(alpha.dimensions(), (8, 8));
    let pixel = alpha.get_pixel(7, 4).0;
    assert!(
        pixel[1] > pixel[0] && pixel[1] > pixel[2],
        "green survives: {pixel:?}"
    );

    let animated = render_webp(WEBP_ANIMATED_8X8);
    assert_eq!(animated.dimensions(), (8, 8));
    let pixel = animated.get_pixel(4, 4).0;
    assert!(pixel[0] > pixel[2], "first (red) frame wins: {pixel:?}");
}

/// VP8X 画布宽度字段在文件里的位置：12 字节文件头 + 8 字节 chunk 头 + 4 字节标志。
const VP8X_CANVAS_WIDTH_AT: usize = 24;

#[test]
fn rejects_webp_whose_canvas_disagrees_with_the_bitstream() {
    // 画布改成 16×8、码流仍是 8×8：不预检的话解码器会在拷贝像素时 panic。
    let mut webp = WEBP_LOSSY_ALPHA_8X8.to_vec();
    webp[VP8X_CANVAS_WIDTH_AT] = 0x0f;
    assert_eq!(render_jpeg(&webp), Err(reason::DECODE_FAILED));
}
