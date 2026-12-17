use super::*;
use image::{ImageBuffer, ImageEncoder, Rgb, Rgba};

fn png(width: u32, height: u32) -> Vec<u8> {
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
        ImageBuffer::from_pixel(width, height, Rgba([10, 20, 30, 255]));
    let mut out = Vec::new();
    image::codecs::png::PngEncoder::new(&mut out)
        .write_image(img.as_raw(), width, height, image::ColorType::Rgba8)
        .expect("encode png");
    out
}

fn jpeg(width: u32, height: u32) -> Vec<u8> {
    let img: ImageBuffer<Rgb<u8>, Vec<u8>> =
        ImageBuffer::from_pixel(width, height, Rgb([200, 120, 40]));
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new(&mut out)
        .encode(img.as_raw(), width, height, image::ColorType::Rgb8)
        .expect("encode jpeg");
    out
}

/// 在 IHDR 之后插一个 `acTL` 块（CRC 不核对，内容无关紧要）。
fn apng(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = png(width, height);
    let after_ihdr = PNG_SIGNATURE.len() + 8 + PNG_IHDR_LEN + 4;
    let mut chunk = 8u32.to_be_bytes().to_vec();
    chunk.extend_from_slice(b"acTL");
    chunk.extend_from_slice(&[0, 0, 0, 2, 0, 0, 0, 0]);
    chunk.extend_from_slice(&[0, 0, 0, 0]);
    bytes.splice(after_ihdr..after_ihdr, chunk);
    bytes
}

fn riff(chunks: &[(&[u8; 4], Vec<u8>)]) -> Vec<u8> {
    let mut body = b"WEBP".to_vec();
    for (kind, data) in chunks {
        body.extend_from_slice(*kind);
        body.extend_from_slice(&(data.len() as u32).to_le_bytes());
        body.extend_from_slice(data);
        if data.len() % 2 == 1 {
            body.push(0);
        }
    }
    let mut bytes = b"RIFF".to_vec();
    bytes.extend_from_slice(&(body.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&body);
    bytes
}

fn vp8x(flags: u8, width: u32, height: u32) -> Vec<u8> {
    let mut data = vec![flags, 0, 0, 0];
    data.extend_from_slice(&(width - 1).to_le_bytes()[..3]);
    data.extend_from_slice(&(height - 1).to_le_bytes()[..3]);
    data
}

fn vp8(width: u16, height: u16) -> Vec<u8> {
    let mut data = vec![0x10, 0x02, 0x00, 0x9D, 0x01, 0x2A];
    data.extend_from_slice(&width.to_le_bytes());
    data.extend_from_slice(&height.to_le_bytes());
    data
}

fn vp8l(width: u32, height: u32) -> Vec<u8> {
    let bits = (width - 1) | ((height - 1) << 14);
    let mut data = vec![VP8L_SIGNATURE];
    data.extend_from_slice(&bits.to_le_bytes());
    data
}

#[test]
fn accepts_static_png_jpeg_and_webp() {
    let png = inspect_starter_image(&png(640, 360)).unwrap();
    assert_eq!(
        (png.media_type, png.width, png.height),
        ("image/png", 640, 360)
    );
    let jpeg = inspect_starter_image(&jpeg(320, 200)).unwrap();
    assert_eq!(
        (jpeg.media_type, jpeg.width, jpeg.height),
        ("image/jpeg", 320, 200)
    );
    for (bytes, size) in [
        (riff(&[(b"VP8 ", vp8(800, 450))]), (800, 450)),
        (riff(&[(b"VP8L", vp8l(1440, 900))]), (1440, 900)),
        (
            riff(&[(b"VP8X", vp8x(0x10, 1200, 600)), (b"VP8L", vp8l(1200, 600))]),
            (1200, 600),
        ),
    ] {
        let info = inspect_starter_image(&bytes).unwrap();
        assert_eq!(
            (info.media_type, info.width, info.height),
            ("image/webp", size.0, size.1)
        );
    }
}

#[test]
fn rejects_animation() {
    assert!(inspect_starter_image(&apng(64, 64))
        .unwrap_err()
        .contains("APNG"));
    let flagged = riff(&[(b"VP8X", vp8x(VP8X_ANIMATION_FLAG, 64, 64))]);
    assert!(inspect_starter_image(&flagged)
        .unwrap_err()
        .contains("animated"));
    let anim_chunk = riff(&[(b"VP8X", vp8x(0, 64, 64)), (b"ANIM", vec![0; 6])]);
    assert!(inspect_starter_image(&anim_chunk)
        .unwrap_err()
        .contains("animated"));
}

#[test]
fn rejects_oversize_dimensions_and_bytes() {
    assert!(inspect_starter_image(&png(1441, 10)).is_err());
    assert!(inspect_starter_image(&riff(&[(b"VP8X", vp8x(0, 10, 1441))])).is_err());
    let mut large = png(16, 16);
    large.resize(STARTER_IMAGE_MAX_BYTES as usize + 1, 0);
    assert!(inspect_starter_image(&large).unwrap_err().contains("bytes"));
}

#[test]
fn rejects_svg_gif_and_truncated_headers() {
    for bytes in [
        b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>".to_vec(),
        b"GIF89a\x01\x00\x01\x00".to_vec(),
        PNG_SIGNATURE.to_vec(),
        vec![0xFF, 0xD8, 0xFF, 0xD9],
        riff(&[(b"ALPH", vec![0; 4])]),
        b"RIFF\x04\x00\x00\x00WEBP".to_vec(),
    ] {
        assert!(inspect_starter_image(&bytes).is_err(), "{bytes:?}");
    }
}
