//! WebP 解码前的头部预检（纯函数，各平台都能单测）。
//!
//! image 0.24 的 webp 解码器在构造时就把整帧解完，`Limits`（[`DECODE_MAX_DIMENSION`] /
//! [`DECODE_MAX_ALLOC`]）要等解完才检查，挡不住头部声明的超大尺寸；它也不核对 VP8X 画布、
//! ANMF 帧与码流头里的尺寸，对不上时会在填缓冲区时 panic。这里只读 chunk 头与码流头，
//! 按解码器的读取顺序找到它会解的那几帧：超限、尺寸对不上、截断的一律先按 `decode_failed`
//! 挡掉；码流内部的数据仍交给解码器自己报错。

use super::constants::webp::{
    ANMF_HEADER_LEN, ANMF_HEIGHT_OFFSET, ANMF_OFFSET_SCALE, ANMF_WIDTH_OFFSET, ANMF_X_OFFSET,
    ANMF_Y_OFFSET, BYTES_PER_PIXEL, CHUNK_ALIGN, CHUNK_HEADER_LEN, DIMENSION_BITS, DIMENSION_MASK,
    FILE_HEADER_LEN, FOURCC_ALPH, FOURCC_ANMF, FOURCC_LEN, FOURCC_VP8, FOURCC_VP8L, FOURCC_VP8X,
    STORED_MINUS_ONE, U16_LEN, U24_LEN, U32_LEN, VP8L_SIGNATURE, VP8L_SIZE_OFFSET,
    VP8X_HEIGHT_OFFSET, VP8X_WIDTH_OFFSET, VP8_HEIGHT_OFFSET, VP8_INTERFRAME_FLAG, VP8_SYNC_CODE,
    VP8_SYNC_OFFSET, VP8_WIDTH_OFFSET, WEBP_MAGIC, WEBP_MAGIC_OFFSET,
};
use super::constants::{reason, DECODE_MAX_ALLOC, DECODE_MAX_DIMENSION};

type CheckResult<T> = Result<T, &'static str>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Size {
    width: u32,
    height: u32,
}

/// 解码器会解的一帧：码流头里的尺寸，以及解出来是不是 RGBA（VP8L、ALPH + VP8）。
#[derive(Debug, Clone, Copy)]
struct Frame {
    size: Size,
    rgba: bool,
}

struct Chunk<'a> {
    fourcc: [u8; FOURCC_LEN],
    payload: &'a [u8],
}

/// 逐个读 RIFF chunk。最后一个 chunk 被截断时和解码器一样只给出剩下的字节。
struct Chunks<'a> {
    rest: &'a [u8],
}

impl<'a> Chunks<'a> {
    fn next_chunk(&mut self) -> Option<Chunk<'a>> {
        let rest = self.rest;
        let fourcc = rest.get(..FOURCC_LEN)?.try_into().ok()?;
        let size = usize::try_from(read_le(rest, FOURCC_LEN, U32_LEN)?).ok()?;
        let body = rest.get(CHUNK_HEADER_LEN..)?;
        let padded = size.saturating_add(size % CHUNK_ALIGN);
        let payload = &body[..size.min(body.len())];
        self.rest = &body[padded.min(body.len())..];
        Some(Chunk { fourcc, payload })
    }
}

/// 解码前检查；不是 `RIFF....WEBP` 返回 `format_unsupported`，其余问题返回 `decode_failed`。
pub fn check(raw: &[u8]) -> CheckResult<()> {
    if raw.get(WEBP_MAGIC_OFFSET..FILE_HEADER_LEN) != Some(WEBP_MAGIC.as_slice()) {
        return Err(reason::FORMAT_UNSUPPORTED);
    }
    let mut chunks = Chunks {
        rest: &raw[FILE_HEADER_LEN..],
    };
    let first = chunks.next_chunk().ok_or(reason::DECODE_FAILED)?;
    match first.fourcc {
        FOURCC_VP8 | FOURCC_VP8L => check_size(frame_at(&first, &mut chunks)?.size),
        FOURCC_VP8X => check_extended(first.payload, chunks),
        _ => Err(reason::DECODE_FAILED),
    }
}

/// VP8X 之后，解码器只解第一个 ANMF 和第一个静态帧（VP8 / VP8L / ALPH + VP8），其余跳过。
fn check_extended(header: &[u8], mut chunks: Chunks<'_>) -> CheckResult<()> {
    let canvas = Size {
        width: read_field(header, VP8X_WIDTH_OFFSET, U24_LEN)? + STORED_MINUS_ONE,
        height: read_field(header, VP8X_HEIGHT_OFFSET, U24_LEN)? + STORED_MINUS_ONE,
    };
    check_size(canvas)?;
    let mut anim_checked = false;
    let mut static_checked = false;
    while let Some(chunk) = chunks.next_chunk() {
        match chunk.fourcc {
            FOURCC_ANMF if !anim_checked => {
                anim_checked = true;
                check_anim_frame(chunk.payload, canvas)?;
            }
            FOURCC_VP8 | FOURCC_VP8L | FOURCC_ALPH if !static_checked => {
                static_checked = true;
                // 静态图按画布尺寸分配输出缓冲区，再整块拷贝码流解出的像素。
                if frame_at(&chunk, &mut chunks)?.size != canvas {
                    return Err(reason::DECODE_FAILED);
                }
            }
            _ => {}
        }
    }
    if anim_checked || static_checked {
        Ok(())
    } else {
        Err(reason::DECODE_FAILED)
    }
}

/// 动画只解第一帧：帧须落在画布内、与码流尺寸一致。帧比画布小时解码器先在 RGBA 画布上
/// 合成，再拷进按这一帧色彩类型算长度的缓冲区，RGB 帧（3 字节）会长度不等而 panic。
fn check_anim_frame(payload: &[u8], canvas: Size) -> CheckResult<()> {
    let x = read_field(payload, ANMF_X_OFFSET, U24_LEN)? * ANMF_OFFSET_SCALE;
    let y = read_field(payload, ANMF_Y_OFFSET, U24_LEN)? * ANMF_OFFSET_SCALE;
    let size = Size {
        width: read_field(payload, ANMF_WIDTH_OFFSET, U24_LEN)? + STORED_MINUS_ONE,
        height: read_field(payload, ANMF_HEIGHT_OFFSET, U24_LEN)? + STORED_MINUS_ONE,
    };
    if x + size.width > canvas.width || y + size.height > canvas.height {
        return Err(reason::DECODE_FAILED);
    }
    let mut inner = Chunks {
        rest: payload
            .get(ANMF_HEADER_LEN..)
            .ok_or(reason::DECODE_FAILED)?,
    };
    let first = inner.next_chunk().ok_or(reason::DECODE_FAILED)?;
    let frame = frame_at(&first, &mut inner)?;
    if frame.size != size || (size != canvas && !frame.rgba) {
        return Err(reason::DECODE_FAILED);
    }
    Ok(())
}

/// 解码器在这个位置会解的帧；ALPH 后面必须紧跟 VP8。
fn frame_at(chunk: &Chunk<'_>, chunks: &mut Chunks<'_>) -> CheckResult<Frame> {
    match chunk.fourcc {
        FOURCC_VP8 => Ok(Frame {
            size: vp8_size(chunk.payload)?,
            rgba: false,
        }),
        FOURCC_VP8L => Ok(Frame {
            size: vp8l_size(chunk.payload)?,
            rgba: true,
        }),
        FOURCC_ALPH => match chunks.next_chunk() {
            Some(lossy) if lossy.fourcc == FOURCC_VP8 => Ok(Frame {
                size: vp8_size(lossy.payload)?,
                rgba: true,
            }),
            _ => Err(reason::DECODE_FAILED),
        },
        _ => Err(reason::DECODE_FAILED),
    }
}

/// 解码器只解关键帧。
fn vp8_size(payload: &[u8]) -> CheckResult<Size> {
    let tag = *payload.first().ok_or(reason::DECODE_FAILED)?;
    let sync_end = VP8_SYNC_OFFSET + VP8_SYNC_CODE.len();
    if tag & VP8_INTERFRAME_FLAG != 0
        || payload.get(VP8_SYNC_OFFSET..sync_end) != Some(VP8_SYNC_CODE.as_slice())
    {
        return Err(reason::DECODE_FAILED);
    }
    Ok(Size {
        width: read_field(payload, VP8_WIDTH_OFFSET, U16_LEN)? & DIMENSION_MASK,
        height: read_field(payload, VP8_HEIGHT_OFFSET, U16_LEN)? & DIMENSION_MASK,
    })
}

fn vp8l_size(payload: &[u8]) -> CheckResult<Size> {
    if payload.first() != Some(&VP8L_SIGNATURE) {
        return Err(reason::DECODE_FAILED);
    }
    let bits = read_field(payload, VP8L_SIZE_OFFSET, U32_LEN)?;
    Ok(Size {
        width: (bits & DIMENSION_MASK) + STORED_MINUS_ONE,
        height: ((bits >> DIMENSION_BITS) & DIMENSION_MASK) + STORED_MINUS_ONE,
    })
}

/// 和 png / jpeg 同一套上限：边长不超过 [`DECODE_MAX_DIMENSION`]，按 RGBA8 估算的缓冲区
/// 不超过 [`DECODE_MAX_ALLOC`]。
fn check_size(size: Size) -> CheckResult<()> {
    let edge_ok = |edge: u32| edge != 0 && edge <= DECODE_MAX_DIMENSION;
    let bytes = u64::from(size.width) * u64::from(size.height) * BYTES_PER_PIXEL;
    if edge_ok(size.width) && edge_ok(size.height) && bytes <= DECODE_MAX_ALLOC {
        Ok(())
    } else {
        Err(reason::DECODE_FAILED)
    }
}

fn read_field(bytes: &[u8], offset: usize, len: usize) -> CheckResult<u32> {
    read_le(bytes, offset, len).ok_or(reason::DECODE_FAILED)
}

/// 从 `offset` 起读 `len`（不超过 4）个字节的小端无符号数；越界返回 `None`。
fn read_le(bytes: &[u8], offset: usize, len: usize) -> Option<u32> {
    let field = bytes.get(offset..offset.checked_add(len)?)?;
    Some(
        field
            .iter()
            .rev()
            .fold(0, |value, &byte| (value << u8::BITS) | u32::from(byte)),
    )
}

#[cfg(test)]
#[path = "webp_header_tests.rs"]
mod tests;
