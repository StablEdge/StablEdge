//! `webp_header.rs` 的单元测试：在内存里拼 chunk，只造头部，不需要真实码流。

use super::*;

fn chunk(fourcc: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    let mut out = fourcc.to_vec();
    out.extend(u32::try_from(payload.len()).expect("small").to_le_bytes());
    out.extend_from_slice(payload);
    if payload.len() % 2 == 1 {
        out.push(0);
    }
    out
}

fn riff(chunks: &[Vec<u8>]) -> Vec<u8> {
    let body = chunks.concat();
    let mut out = b"RIFF".to_vec();
    out.extend(u32::try_from(body.len() + 4).expect("small").to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend(body);
    out
}

fn u24(value: u32) -> [u8; 3] {
    let [low, mid, high, _] = value.to_le_bytes();
    [low, mid, high]
}

/// 关键帧头：帧标签 bit0 为 0，接起始码与 14 位宽高。
fn vp8(width: u16, height: u16) -> Vec<u8> {
    let mut payload = vec![0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a];
    payload.extend(width.to_le_bytes());
    payload.extend(height.to_le_bytes());
    chunk(b"VP8 ", &payload)
}

fn vp8l(width: u32, height: u32) -> Vec<u8> {
    let bits = (width - 1) | ((height - 1) << 14);
    let mut payload = vec![0x2f];
    payload.extend(bits.to_le_bytes());
    chunk(b"VP8L", &payload)
}

fn vp8x(flags: u8, width: u32, height: u32) -> Vec<u8> {
    let mut payload = vec![flags, 0, 0, 0];
    payload.extend(u24(width - 1));
    payload.extend(u24(height - 1));
    chunk(b"VP8X", &payload)
}

fn alph() -> Vec<u8> {
    chunk(b"ALPH", &[0])
}

fn anim() -> Vec<u8> {
    chunk(b"ANIM", &[0; 6])
}

fn anmf(x: u32, y: u32, width: u32, height: u32, frame: &[Vec<u8>]) -> Vec<u8> {
    let mut payload = Vec::new();
    for field in [x / 2, y / 2, width - 1, height - 1, 100] {
        payload.extend(u24(field));
    }
    payload.push(0);
    payload.extend(frame.concat());
    chunk(b"ANMF", &payload)
}

const FAILED: Result<(), &str> = Err(reason::DECODE_FAILED);

#[test]
fn accepts_simple_and_extended_headers() {
    assert_eq!(check(&riff(&[vp8(640, 480)])), Ok(()));
    assert_eq!(check(&riff(&[vp8l(640, 480)])), Ok(()));
    // 刚好等于内存上限：8192 × 8192 × 4 = 256 MiB。
    assert_eq!(check(&riff(&[vp8l(8192, 8192)])), Ok(()));
    assert_eq!(
        check(&riff(&[vp8x(0x10, 64, 32), alph(), vp8(64, 32)])),
        Ok(())
    );
    // 解码器忽略的元数据 chunk 放在哪都行，末尾那个被截断也不影响。
    let mut tail = riff(&[vp8x(0, 64, 32), vp8l(64, 32), chunk(b"EXIF", &[1, 2, 3, 4])]);
    tail.truncate(tail.len() - 2);
    assert_eq!(check(&tail), Ok(()));
}

#[test]
fn rejects_sizes_over_the_decode_limits() {
    assert_eq!(check(&riff(&[vp8l(16_384, 16_384)])), FAILED);
    assert_eq!(check(&riff(&[vp8(16_383, 16_383)])), FAILED);
    assert_eq!(check(&riff(&[vp8(0, 8)])), FAILED);
    assert_eq!(check(&riff(&[vp8x(0, 20_000, 10), vp8l(16, 16)])), FAILED);
    let huge = riff(&[vp8x(0, 16_384, 16_384), vp8l(16_384, 16_384)]);
    assert_eq!(check(&huge), FAILED);
}

#[test]
fn rejects_canvas_and_bitstream_mismatch() {
    assert_eq!(check(&riff(&[vp8x(0, 64, 64), vp8l(32, 32)])), FAILED);
    assert_eq!(
        check(&riff(&[vp8x(0x10, 64, 64), alph(), vp8(32, 32)])),
        FAILED
    );
    // ALPH 后面必须紧跟 VP8。
    assert_eq!(
        check(&riff(&[vp8x(0x10, 64, 64), alph(), vp8l(64, 64)])),
        FAILED
    );
    // 只有 VP8X，没有任何图像数据。
    assert_eq!(check(&riff(&[vp8x(0, 64, 64)])), FAILED);
}

#[test]
fn checks_the_first_animation_frame() {
    let animated = |frame: Vec<u8>| riff(&[vp8x(0x02, 64, 64), anim(), frame]);
    let ok = |frame: Vec<u8>| assert_eq!(check(&animated(frame)), Ok(()));
    let failed = |frame: Vec<u8>| assert_eq!(check(&animated(frame)), FAILED);

    ok(anmf(0, 0, 64, 64, &[vp8l(64, 64)]));
    ok(anmf(0, 0, 64, 64, &[vp8(64, 64)]));
    ok(anmf(16, 16, 32, 32, &[vp8l(32, 32)]));
    ok(anmf(16, 16, 32, 32, &[alph(), vp8(32, 32)]));
    // 声明的帧尺寸和码流对不上。
    failed(anmf(0, 0, 64, 64, &[vp8l(32, 32)]));
    // 帧超出画布。
    failed(anmf(40, 40, 32, 32, &[vp8l(32, 32)]));
    // 比画布小的 RGB 帧：解码器合成时会 panic。
    failed(anmf(16, 16, 32, 32, &[vp8(32, 32)]));
    // 帧头被截断。
    failed(chunk(b"ANMF", &[0; 10]));
}

#[test]
fn rejects_truncated_and_unknown_layouts() {
    let mut cut = riff(&[vp8(64, 64)]);
    cut.truncate(24);
    assert_eq!(check(&cut), FAILED);
    assert_eq!(check(&riff(&[])), FAILED);
    assert_eq!(check(&riff(&[chunk(b"ICCP", &[0; 4])])), FAILED);
    // 顶层第一个 chunk 不能是 ALPH。
    assert_eq!(check(&riff(&[alph(), vp8(64, 64)])), FAILED);
    // 非关键帧、起始码不对、VP8L 签名不对。
    let interframe = chunk(b"VP8 ", &[0x11, 0, 0, 0x9d, 0x01, 0x2a, 8, 0, 8, 0]);
    let bad_sync = chunk(b"VP8 ", &[0x10, 0, 0, 0, 0, 0, 8, 0, 8, 0]);
    let bad_signature = chunk(b"VP8L", &[0x2e, 7, 0xc0, 1, 0]);
    for bitstream in [interframe, bad_sync, bad_signature] {
        assert_eq!(check(&riff(&[bitstream])), FAILED);
    }
}

#[test]
fn reports_non_webp_riff_as_unsupported() {
    let unsupported: Result<(), &str> = Err(reason::FORMAT_UNSUPPORTED);
    assert_eq!(check(b"RIFF\x04\x00\x00\x00WAVEfmt "), unsupported);
    assert_eq!(check(b"RIFF\x04\x00"), unsupported);
}
