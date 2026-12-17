//! 示例卡背景图的字节级检查：只认文件头，不解码像素。
//!
//! 收：静态 PNG、JPEG、静态 WebP（有损 VP8 / 无损 VP8L / 扩展 VP8X 不带动画标志）。
//! 拒：SVG、GIF、APNG（`acTL` 块）、动画 WebP（VP8X 动画标志或 `ANIM` / `ANMF` 块）、
//! 超过 256KB、宽或高超过 1440、文件头对不上。安装、打包、展示三处共用这一份。

pub const STARTER_IMAGE_MAX_BYTES: u64 = 256 * 1024;
pub const STARTER_IMAGE_MAX_DIMENSION: u32 = 1440;

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const PNG_IHDR_LEN: usize = 13;
const JPEG_SOI: &[u8] = &[0xFF, 0xD8, 0xFF];
const WEBP_HEADER_LEN: usize = 12;
const VP8_START_CODE: &[u8] = &[0x9D, 0x01, 0x2A];
const VP8L_SIGNATURE: u8 = 0x2F;
const VP8X_ANIMATION_FLAG: u8 = 0x02;
const DIMENSION_14_BITS: u32 = 0x3FFF;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StarterImageInfo {
    pub media_type: &'static str,
    pub width: u32,
    pub height: u32,
}

/// 返回媒体类型与像素尺寸；不合规时给出写进安装报错的原因。
pub fn inspect_starter_image(bytes: &[u8]) -> Result<StarterImageInfo, String> {
    if bytes.len() as u64 > STARTER_IMAGE_MAX_BYTES {
        return Err(format!(
            "image exceeds {STARTER_IMAGE_MAX_BYTES} bytes ({} bytes)",
            bytes.len()
        ));
    }
    let (media_type, (width, height)) = if bytes.starts_with(PNG_SIGNATURE) {
        ("image/png", png_size(bytes)?)
    } else if bytes.starts_with(JPEG_SOI) {
        ("image/jpeg", jpeg_size(bytes)?)
    } else if bytes.len() >= WEBP_HEADER_LEN && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP"
    {
        ("image/webp", webp_size(bytes)?)
    } else {
        return Err("image must be PNG, JPEG or WebP (SVG and GIF are not accepted)".to_owned());
    };
    if width == 0
        || height == 0
        || width > STARTER_IMAGE_MAX_DIMENSION
        || height > STARTER_IMAGE_MAX_DIMENSION
    {
        return Err(format!(
            "image must be at most {STARTER_IMAGE_MAX_DIMENSION}x{STARTER_IMAGE_MAX_DIMENSION}, got {width}x{height}"
        ));
    }
    Ok(StarterImageInfo {
        media_type,
        width,
        height,
    })
}

fn be_u16(bytes: &[u8], at: usize) -> Option<u32> {
    let slice = bytes.get(at..at + 2)?;
    Some(u32::from(u16::from_be_bytes([slice[0], slice[1]])))
}

fn be_u32(bytes: &[u8], at: usize) -> Option<u32> {
    let slice = bytes.get(at..at + 4)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn le_u16(bytes: &[u8], at: usize) -> Option<u32> {
    let slice = bytes.get(at..at + 2)?;
    Some(u32::from(u16::from_le_bytes([slice[0], slice[1]])))
}

fn le_u32(bytes: &[u8], at: usize) -> Option<u32> {
    let slice = bytes.get(at..at + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn le_u24(bytes: &[u8], at: usize) -> Option<u32> {
    let slice = bytes.get(at..at + 3)?;
    Some(u32::from(slice[0]) | (u32::from(slice[1]) << 8) | (u32::from(slice[2]) << 16))
}

/// 首块必须是 IHDR；`acTL` 只能出现在 IDAT 之前，扫到 IDAT 即可停。
fn png_size(bytes: &[u8]) -> Result<(u32, u32), String> {
    let truncated = || "PNG header is truncated".to_owned();
    let mut offset = PNG_SIGNATURE.len();
    let mut size = None;
    loop {
        let length = be_u32(bytes, offset).ok_or_else(truncated)? as usize;
        let kind = bytes.get(offset + 4..offset + 8).ok_or_else(truncated)?;
        let data = offset + 8;
        if size.is_none() {
            if kind != b"IHDR" || length != PNG_IHDR_LEN {
                return Err("PNG must start with an IHDR chunk".to_owned());
            }
            size = Some((
                be_u32(bytes, data).ok_or_else(truncated)?,
                be_u32(bytes, data + 4).ok_or_else(truncated)?,
            ));
        }
        match kind {
            b"acTL" => return Err("animated PNG (APNG) is not accepted".to_owned()),
            b"IDAT" | b"IEND" => return size.ok_or_else(truncated),
            _ => {}
        }
        // 长度 + 类型 + 数据 + CRC；溢出或越界都算截断。
        offset = data
            .checked_add(length)
            .and_then(|end| end.checked_add(4))
            .filter(|end| *end <= bytes.len())
            .ok_or_else(truncated)?;
    }
}

/// 逐段跳到第一个 SOFn（C0～CF，除去 DHT C4、JPG C8、DAC CC），读高、宽。
fn jpeg_size(bytes: &[u8]) -> Result<(u32, u32), String> {
    let missing = || "JPEG frame header (SOF) not found".to_owned();
    let mut offset = 2;
    loop {
        if *bytes.get(offset).ok_or_else(missing)? != 0xFF {
            return Err(missing());
        }
        while bytes.get(offset) == Some(&0xFF) {
            offset += 1;
        }
        let marker = *bytes.get(offset).ok_or_else(missing)?;
        offset += 1;
        match marker {
            0x01 | 0xD0..=0xD7 => continue,
            0xD9 | 0xDA => return Err(missing()),
            0xC0..=0xCF if !matches!(marker, 0xC4 | 0xC8 | 0xCC) => {
                let height = be_u16(bytes, offset + 3).ok_or_else(missing)?;
                let width = be_u16(bytes, offset + 5).ok_or_else(missing)?;
                return Ok((width, height));
            }
            _ => {
                let length = be_u16(bytes, offset).ok_or_else(missing)? as usize;
                if length < 2 {
                    return Err(missing());
                }
                offset += length;
            }
        }
    }
}

/// RIFF 块逐个过一遍：任何 `ANIM` / `ANMF` 都按动图拒绝；尺寸取首块。
fn webp_size(bytes: &[u8]) -> Result<(u32, u32), String> {
    let truncated = || "WebP header is truncated".to_owned();
    let mut offset = WEBP_HEADER_LEN;
    let mut size = None;
    while offset + 8 <= bytes.len() {
        let kind = &bytes[offset..offset + 4];
        let length = le_u32(bytes, offset + 4).ok_or_else(truncated)? as usize;
        let data = offset + 8;
        let chunk = bytes
            .get(data..data.checked_add(length).ok_or_else(truncated)?)
            .ok_or_else(truncated)?;
        match kind {
            b"ANIM" | b"ANMF" => return Err("animated WebP is not accepted".to_owned()),
            _ if size.is_some() => {}
            b"VP8X" => {
                if chunk.first().ok_or_else(truncated)? & VP8X_ANIMATION_FLAG != 0 {
                    return Err("animated WebP is not accepted".to_owned());
                }
                size = Some((
                    le_u24(chunk, 4).ok_or_else(truncated)? + 1,
                    le_u24(chunk, 7).ok_or_else(truncated)? + 1,
                ));
            }
            b"VP8 " => {
                if chunk.get(3..6) != Some(VP8_START_CODE) {
                    return Err("WebP VP8 frame header is invalid".to_owned());
                }
                size = Some((
                    le_u16(chunk, 6).ok_or_else(truncated)? & DIMENSION_14_BITS,
                    le_u16(chunk, 8).ok_or_else(truncated)? & DIMENSION_14_BITS,
                ));
            }
            b"VP8L" => {
                if chunk.first() != Some(&VP8L_SIGNATURE) {
                    return Err("WebP VP8L header is invalid".to_owned());
                }
                let bits = le_u32(chunk, 1).ok_or_else(truncated)?;
                size = Some((
                    (bits & DIMENSION_14_BITS) + 1,
                    ((bits >> 14) & DIMENSION_14_BITS) + 1,
                ));
            }
            _ => return Err("WebP must start with a VP8, VP8L or VP8X chunk".to_owned()),
        }
        // 块数据按偶数字节对齐。
        offset = data + length + (length & 1);
    }
    size.ok_or_else(truncated)
}

#[cfg(test)]
#[path = "image_tests.rs"]
mod tests;
