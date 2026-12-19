//! 缩略图：4K 截图缩到长边 ≤ 上限、体积小；非图片 / 超限 / 坏图返回空串；svg 不解码。

use super::*;
use std::path::PathBuf;

const UHD_WIDTH: u32 = 3840;
const UHD_HEIGHT: u32 = 2160;
const THUMBNAIL_BYTES_BUDGET: usize = 100 * 1024;
/// 噪声夹具左上角的全透明方块边长（源图像素），缩到 512 后约 64 px，足够取样。
const NOISE_CLEAR_PATCH: u32 = 480;
/// 截图夹具四周的透明边宽（源图像素）。
const SHOT_TRANSPARENT_MARGIN: u32 = 160;
/// 截图夹具顶部标题栏高度（源图像素）。
const SHOT_TITLE_BAR_HEIGHT: u32 = 120;
const SHOT_TITLE_BAR_COLOR: [u8; 4] = [32, 33, 36, 255];
const SHOT_BODY_COLOR: [u8; 4] = [245, 246, 248, 255];
const TRANSPARENT: [u8; 4] = [0, 0, 0, 0];
/// 解压炸弹夹具声明的边长：低于边长上限，但 RGBA8 全图要 16000×16000×4 ≈ 977 MiB。
const BOMB_EDGE: u32 = 16_000;
/// `IHDR` + 16000×16000 / 8 bit / RGBA 的 CRC-32（zlib.crc32 算好写死）。
const BOMB_IHDR_CRC: u32 = 0x417E_DFDE;
/// 空载荷的 zlib 流（`zlib.compress(b"")`）。
const BOMB_IDAT_DATA: [u8; 8] = [0x78, 0x9C, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01];
const BOMB_IDAT_CRC: u32 = 0x4806_89D2;
const IEND_CRC: u32 = 0xAE42_6082;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
/// 铺白底后每个通道至少这么亮才算“接近白色”（留出 JPEG 量化误差）。
const NEAR_WHITE_MIN: u8 = 235;

pub(super) fn write(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, bytes).expect("write fixture");
    path
}

fn encode_png(image: image::RgbaImage) -> Vec<u8> {
    let mut out = Vec::new();
    image::DynamicImage::ImageRgba8(image)
        .write_to(&mut Cursor::new(&mut out), image::ImageOutputFormat::Png)
        .expect("encode fixture png");
    out
}

/// 逐像素噪声图（PNG 压不下来）。`alpha` 时透明度横向渐变，左上角另留一块全透明区域。
fn uhd_noise_png(alpha: bool) -> Vec<u8> {
    encode_png(image::RgbaImage::from_fn(UHD_WIDTH, UHD_HEIGHT, |x, y| {
        let a = if !alpha {
            u8::MAX
        } else if x < NOISE_CLEAR_PATCH && y < NOISE_CLEAR_PATCH {
            0
        } else {
            (x * 255 / UHD_WIDTH) as u8
        };
        image::Rgba([(x % 256) as u8, (y % 256) as u8, ((x ^ y) % 256) as u8, a])
    }))
}

/// 接近真实窗口截图：透明边 + 深色标题栏 + 大块纯色正文。
fn uhd_transparent_screenshot_png() -> Vec<u8> {
    let m = SHOT_TRANSPARENT_MARGIN;
    encode_png(image::RgbaImage::from_fn(UHD_WIDTH, UHD_HEIGHT, |x, y| {
        let inside = x >= m && x < UHD_WIDTH - m && y >= m && y < UHD_HEIGHT - m;
        let color = if !inside {
            TRANSPARENT
        } else if y < m + SHOT_TITLE_BAR_HEIGHT {
            SHOT_TITLE_BAR_COLOR
        } else {
            SHOT_BODY_COLOR
        };
        image::Rgba(color)
    }))
}

/// 走完整入口生成缩略图，检查体积与长边，返回 `(mime, 解码后的缩略图)`。
fn thumbnail_of(dir: &Path, png: &[u8]) -> (String, image::DynamicImage) {
    let path = write(dir, "shot.png", png);
    let (mime, bytes) = decode_data_url(&make_thumbnail_data_url(&path, "shot.png"));
    assert!(
        bytes.len() < THUMBNAIL_BYTES_BUDGET,
        "{mime}: {}",
        bytes.len()
    );
    let thumb = image::load_from_memory(&bytes).expect("decode thumbnail");
    assert!(thumb.width().max(thumb.height()) <= THUMBNAIL_MAX_EDGE);
    (mime, thumb)
}

fn push_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8], crc: u32) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&crc.to_be_bytes());
}

/// 几十字节的合法 PNG 头：声明 [`BOMB_EDGE`]² RGBA8，IDAT 只有空 zlib 流。
fn decompression_bomb_png() -> Vec<u8> {
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&BOMB_EDGE.to_be_bytes());
    ihdr.extend_from_slice(&BOMB_EDGE.to_be_bytes());
    // bit depth 8, color type 6 (RGBA), compression / filter / interlace = 0
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    let mut png = PNG_SIGNATURE.to_vec();
    push_chunk(&mut png, b"IHDR", &ihdr, BOMB_IHDR_CRC);
    push_chunk(&mut png, b"IDAT", &BOMB_IDAT_DATA, BOMB_IDAT_CRC);
    push_chunk(&mut png, b"IEND", &[], IEND_CRC);
    png
}

fn decode_data_url(url: &str) -> (String, Vec<u8>) {
    let (head, b64) = url.split_once(";base64,").expect("data url");
    let mime = head.trim_start_matches("data:").to_string();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .expect("base64");
    (mime, bytes)
}

#[test]
fn opaque_uhd_screenshot_becomes_small_jpeg() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (mime, thumb) = thumbnail_of(dir.path(), &uhd_noise_png(false));
    assert_eq!(thumb.width(), THUMBNAIL_MAX_EDGE, "aspect ratio kept");
    assert_eq!(mime, JPEG_MIME);
}

#[test]
fn transparent_screenshot_stays_png() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (mime, thumb) = thumbnail_of(dir.path(), &uhd_transparent_screenshot_png());
    assert_eq!(thumb.width(), THUMBNAIL_MAX_EDGE, "aspect ratio kept");
    assert_eq!(mime, PNG_MIME);
    assert_eq!(
        thumb.to_rgba8().get_pixel(0, 0).0[3],
        0,
        "margin stays clear"
    );
}

#[test]
fn transparent_png_over_budget_falls_back_to_white_jpeg() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (mime, thumb) = thumbnail_of(dir.path(), &uhd_noise_png(true));
    assert_eq!(thumb.width(), THUMBNAIL_MAX_EDGE, "aspect ratio kept");
    assert_eq!(mime, JPEG_MIME);
    // 源图全透明方块的中心，按缩放比例换算到缩略图坐标。
    let probe = NOISE_CLEAR_PATCH / 2 * thumb.width() / UHD_WIDTH;
    let pixel = thumb.to_rgb8().get_pixel(probe, probe).0;
    assert!(
        pixel.iter().all(|&c| c >= NEAR_WHITE_MIN),
        "transparent area flattened on white: {pixel:?}"
    );
}

#[test]
fn small_image_is_not_upscaled() {
    let image = image::RgbImage::from_pixel(40, 20, image::Rgb([1, 2, 3]));
    let mut png = Vec::new();
    image::DynamicImage::ImageRgb8(image)
        .write_to(&mut Cursor::new(&mut png), image::ImageOutputFormat::Png)
        .expect("encode");
    let (_, bytes) = encode_thumbnail(&png).expect("thumbnail");
    let thumb = image::load_from_memory(&bytes).expect("decode");
    assert_eq!((thumb.width(), thumb.height()), (40, 20));
}

#[test]
fn non_image_oversized_and_corrupt_inputs_return_empty() {
    let dir = tempfile::tempdir().expect("tempdir");
    let text = write(dir.path(), "notes.txt", b"hello");
    assert_eq!(make_thumbnail_data_url(&text, "notes.txt"), "");

    let corrupt = write(dir.path(), "broken.png", b"not a png at all");
    assert_eq!(make_thumbnail_data_url(&corrupt, "broken.png"), "");

    // 稀疏扩展：只改元信息里的长度，超过上限时连读都不读。
    let huge = dir.path().join("huge.png");
    std::fs::File::create(&huge)
        .and_then(|file| file.set_len(THUMBNAIL_SOURCE_MAX_BYTES + 1))
        .expect("sparse file");
    assert_eq!(make_thumbnail_data_url(&huge, "huge.png"), "");

    let missing = dir.path().join("missing.png");
    assert_eq!(make_thumbnail_data_url(&missing, "missing.png"), "");
}

/// 0045：生图结果最大 20 MiB，10~20 MiB 的 PNG 也要出缩略图（IEND 后补零撑大体积）。
#[test]
fn generated_png_up_to_result_cap_gets_thumbnail() {
    const OLD_CAP: u64 = 10 * 1024 * 1024;
    const PADDED_LEN: u64 = 15 * 1024 * 1024;
    const { assert!(PADDED_LEN > OLD_CAP && PADDED_LEN <= THUMBNAIL_SOURCE_MAX_BYTES) };
    let pixel = image::Rgba([9, 8, 7, 255]);
    let mut png = encode_png(image::RgbaImage::from_pixel(64, 32, pixel));
    png.resize(PADDED_LEN as usize, 0);
    let dir = tempfile::tempdir().expect("tempdir");
    let path = write(dir.path(), "creative-image-1.png", &png);
    let (mime, bytes) = decode_data_url(&make_thumbnail_data_url(&path, "creative-image-1.png"));
    assert_eq!(mime, JPEG_MIME);
    let thumb = image::load_from_memory(&bytes).expect("decode thumbnail");
    assert_eq!((thumb.width(), thumb.height()), (64, 32));
}

#[test]
fn decompression_bomb_png_is_rejected_by_alloc_limit() {
    let png = decompression_bomb_png();
    const {
        assert!(
            BOMB_EDGE <= THUMBNAIL_DECODE_MAX_DIMENSION,
            "只靠内存上限拦截"
        )
    };
    assert!(u64::from(BOMB_EDGE).pow(2) * 4 > THUMBNAIL_DECODE_MAX_ALLOC);
    // 头部合法：读得出声明尺寸，说明拒绝不是因为夹具本身坏了。
    let dims = image::io::Reader::new(Cursor::new(&png))
        .with_guessed_format()
        .expect("guess format")
        .into_dimensions()
        .expect("valid header");
    assert_eq!(dims, (BOMB_EDGE, BOMB_EDGE));

    match decode_limited(&png) {
        Err(image::ImageError::Limits(err)) => {
            assert_eq!(err.kind(), image::error::LimitErrorKind::InsufficientMemory)
        }
        Err(err) => panic!("expected alloc limit error, got {err:?}"),
        Ok(image) => panic!("bomb decoded: {}x{}", image.width(), image.height()),
    }
    assert!(encode_thumbnail(&png).is_none());

    let dir = tempfile::tempdir().expect("tempdir");
    let path = write(dir.path(), "bomb.png", &png);
    assert_eq!(make_thumbnail_data_url(&path, "bomb.png"), "");
}

#[test]
fn undecodable_formats_pass_through_or_fall_back_to_empty() {
    let dir = tempfile::tempdir().expect("tempdir");
    let svg = write(
        dir.path(),
        "logo.svg",
        b"<svg xmlns='http://www.w3.org/2000/svg'/>",
    );
    let (mime, bytes) = decode_data_url(&make_thumbnail_data_url(&svg, "logo.svg"));
    assert_eq!(mime, "image/svg+xml");
    assert!(bytes.starts_with(b"<svg"));

    let big_gif = dir.path().join("anim.gif");
    std::fs::File::create(&big_gif)
        .and_then(|file| file.set_len(THUMBNAIL_PASSTHROUGH_MAX_BYTES + 1))
        .expect("sparse file");
    assert_eq!(make_thumbnail_data_url(&big_gif, "anim.gif"), "");
}
