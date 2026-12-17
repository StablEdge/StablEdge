//! 校验框选窗口提交的 PNG：只看文件头与 IHDR 块（不解码像素），尺寸不能超过所在显示器，
//! 字节数不超过 [`RESULT_MAX_BYTES`]。

use super::constants::RESULT_MAX_BYTES;

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const IHDR_TYPE: &[u8; 4] = b"IHDR";
/// IHDR 数据段固定 13 字节。
const IHDR_DATA_LEN: u32 = 13;
/// 文件头后第一块：长度（4）类型（4）宽（4）高（4）。
const LENGTH_AT: usize = PNG_SIGNATURE.len();
const TYPE_AT: usize = LENGTH_AT + 4;
const WIDTH_AT: usize = TYPE_AT + 4;
const HEIGHT_AT: usize = WIDTH_AT + 4;
const HEADER_END: usize = HEIGHT_AT + 4;

/// PNG 的像素尺寸。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PngSize {
    pub(crate) width: u32,
    pub(crate) height: u32,
}

/// 结果不合格的原因（只进日志，前端统一看 `SCREENSHOT_RESULT_INVALID`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InvalidResult {
    TooLarge { bytes: usize },
    NotPng,
    EmptyImage,
    ExceedsMonitor { width: u32, height: u32 },
}

impl std::fmt::Display for InvalidResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooLarge { bytes } => {
                write!(
                    f,
                    "result is {bytes} bytes, over the {RESULT_MAX_BYTES} byte limit"
                )
            }
            Self::NotPng => f.write_str("result is not a PNG image"),
            Self::EmptyImage => f.write_str("result PNG has zero width or height"),
            Self::ExceedsMonitor { width, height } => {
                write!(f, "result is {width}x{height}, larger than its monitor")
            }
        }
    }
}

fn be_u32(bytes: &[u8], at: usize) -> u32 {
    u32::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

/// 校验结果并取出尺寸；`max_width` / `max_height` 是所在显示器的物理像素。
pub(crate) fn validate(
    png: &[u8],
    max_width: u32,
    max_height: u32,
) -> Result<PngSize, InvalidResult> {
    if png.len() > RESULT_MAX_BYTES {
        return Err(InvalidResult::TooLarge { bytes: png.len() });
    }
    if png.len() < HEADER_END
        || png[..LENGTH_AT] != PNG_SIGNATURE
        || be_u32(png, LENGTH_AT) != IHDR_DATA_LEN
        || &png[TYPE_AT..WIDTH_AT] != IHDR_TYPE
    {
        return Err(InvalidResult::NotPng);
    }
    let size = PngSize {
        width: be_u32(png, WIDTH_AT),
        height: be_u32(png, HEIGHT_AT),
    };
    if size.width == 0 || size.height == 0 {
        return Err(InvalidResult::EmptyImage);
    }
    if size.width > max_width || size.height > max_height {
        return Err(InvalidResult::ExceedsMonitor {
            width: size.width,
            height: size.height,
        });
    }
    Ok(size)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 文件头 + IHDR（后面的块对校验无所谓，随便补几个字节）。
    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = PNG_SIGNATURE.to_vec();
        bytes.extend_from_slice(&IHDR_DATA_LEN.to_be_bytes());
        bytes.extend_from_slice(IHDR_TYPE);
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
        bytes
    }

    #[test]
    fn accepts_a_png_that_fits_the_monitor() {
        assert_eq!(
            validate(&png(1280, 720), 1920, 1080),
            Ok(PngSize {
                width: 1280,
                height: 720
            })
        );
        assert!(validate(&png(1920, 1080), 1920, 1080).is_ok());
    }

    #[test]
    fn rejects_larger_than_the_monitor() {
        assert_eq!(
            validate(&png(1921, 10), 1920, 1080),
            Err(InvalidResult::ExceedsMonitor {
                width: 1921,
                height: 10
            })
        );
        assert!(validate(&png(10, 1081), 1920, 1080).is_err());
    }

    #[test]
    fn rejects_non_png_and_truncated_headers() {
        assert_eq!(validate(b"", 100, 100), Err(InvalidResult::NotPng));
        assert_eq!(
            validate(&png(10, 10)[..20], 100, 100),
            Err(InvalidResult::NotPng)
        );
        let mut jpeg = png(10, 10);
        jpeg[0] = 0xFF;
        assert_eq!(validate(&jpeg, 100, 100), Err(InvalidResult::NotPng));
        let mut wrong_chunk = png(10, 10);
        wrong_chunk[TYPE_AT..WIDTH_AT].copy_from_slice(b"IDAT");
        assert_eq!(validate(&wrong_chunk, 100, 100), Err(InvalidResult::NotPng));
        let mut wrong_len = png(10, 10);
        wrong_len[LENGTH_AT + 3] = 12;
        assert_eq!(validate(&wrong_len, 100, 100), Err(InvalidResult::NotPng));
    }

    #[test]
    fn rejects_empty_images_and_oversized_payloads() {
        assert_eq!(
            validate(&png(0, 10), 100, 100),
            Err(InvalidResult::EmptyImage)
        );
        let mut huge = png(10, 10);
        huge.resize(RESULT_MAX_BYTES + 1, 0);
        assert_eq!(
            validate(&huge, 100, 100),
            Err(InvalidResult::TooLarge {
                bytes: RESULT_MAX_BYTES + 1
            })
        );
        let mut at_limit = png(10, 10);
        at_limit.resize(RESULT_MAX_BYTES, 0);
        assert!(validate(&at_limit, 100, 100).is_ok());
    }
}
