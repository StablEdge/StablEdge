//! 画面帧的纯数据处理：按 offset / stride 把 PipeWire 缓冲里的行拷成紧凑排列，再转成 RGBA。
//! 只认协商时报的四种 4 字节像素格式；不碰 PipeWire 对象，单测直接喂字节。

use std::fmt;

use pipewire::spa::param::video::VideoFormat;

/// 协商时只报这四种：合成器的 SHM 帧基本都是其中之一，别的格式要额外的转换代码。
pub(super) const OFFERED_FORMATS: [VideoFormat; 4] = [
    VideoFormat::BGRx,
    VideoFormat::BGRA,
    VideoFormat::RGBx,
    VideoFormat::RGBA,
];

pub(super) const BYTES_PER_PIXEL: usize = 4;
/// 宽高上限：超出的协商结果按异常处理，免得算缓冲大小时溢出或一次分配过大。
pub(super) const MAX_DIMENSION: u32 = 16_384;
const OPAQUE: u8 = u8::MAX;

/// 一个像素 4 字节里红、绿、蓝各在第几个字节。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PixelLayout {
    Bgrx,
    Bgra,
    Rgbx,
    Rgba,
}

impl PixelLayout {
    fn rgb_offsets(self) -> [usize; 3] {
        match self {
            Self::Bgrx | Self::Bgra => [2, 1, 0],
            Self::Rgbx | Self::Rgba => [0, 1, 2],
        }
    }
}

/// 协商出来的格式对应哪种排列；不在 [`OFFERED_FORMATS`] 里的返回空。
pub(super) fn layout_for(format: VideoFormat) -> Option<PixelLayout> {
    if format == VideoFormat::BGRx {
        Some(PixelLayout::Bgrx)
    } else if format == VideoFormat::BGRA {
        Some(PixelLayout::Bgra)
    } else if format == VideoFormat::RGBx {
        Some(PixelLayout::Rgbx)
    } else if format == VideoFormat::RGBA {
        Some(PixelLayout::Rgba)
    } else {
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum FrameError {
    BadSize { width: u32, height: u32 },
    BadStride { stride: i32, row_bytes: usize },
    Truncated { needed: usize, available: usize },
}

impl fmt::Display for FrameError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BadSize { width, height } => write!(f, "unusable frame size {width}x{height}"),
            Self::BadStride { stride, row_bytes } => {
                write!(f, "stride {stride} cannot hold a {row_bytes}-byte row")
            }
            Self::Truncated { needed, available } => {
                write!(f, "frame needs {needed} bytes but buffer has {available}")
            }
        }
    }
}

/// 一帧在缓冲里的几何：协商的宽高加上 chunk 给的 offset / stride。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct FrameGeometry {
    width: u32,
    height: u32,
    offset: usize,
    stride: usize,
}

impl FrameGeometry {
    /// `stride` 为 0 时按紧凑排列算（有的生产端不填）；负数是自下而上存的，合成器的屏幕流不会这样给，按错处理。
    pub(super) fn new(
        width: u32,
        height: u32,
        offset: u32,
        stride: i32,
    ) -> Result<Self, FrameError> {
        if width == 0 || height == 0 || width > MAX_DIMENSION || height > MAX_DIMENSION {
            return Err(FrameError::BadSize { width, height });
        }
        let row_bytes = width as usize * BYTES_PER_PIXEL;
        let stride = match usize::try_from(stride) {
            Ok(0) => row_bytes,
            Ok(stride) if stride >= row_bytes => stride,
            _ => return Err(FrameError::BadStride { stride, row_bytes }),
        };
        Ok(Self {
            width,
            height,
            offset: offset as usize,
            stride,
        })
    }

    /// 只取从 (x, y) 起 width×height 的子矩形（窗口流的 VideoCrop）；为空、坐标为负或越出整帧时
    /// 返回空，调用方照整帧取。
    pub(super) fn cropped(&self, x: i32, y: i32, width: u32, height: u32) -> Option<Self> {
        let x = u32::try_from(x).ok()?;
        let y = u32::try_from(y).ok()?;
        let inside = x.checked_add(width)? <= self.width && y.checked_add(height)? <= self.height;
        if width == 0 || height == 0 || !inside {
            return None;
        }
        let offset = self
            .offset
            .checked_add(y as usize * self.stride)?
            .checked_add(x as usize * BYTES_PER_PIXEL)?;
        Some(Self {
            width,
            height,
            offset,
            stride: self.stride,
        })
    }

    pub(super) fn width(&self) -> u32 {
        self.width
    }

    pub(super) fn height(&self) -> u32 {
        self.height
    }

    fn row_bytes(&self) -> usize {
        self.width as usize * BYTES_PER_PIXEL
    }

    /// 最后一行的末尾在缓冲里的位置；宽高有上限，乘加不会溢出，仍用 checked 防将来改上限。
    fn needed(&self) -> Option<usize> {
        let last_row = self.stride.checked_mul(self.height as usize - 1)?;
        self.offset
            .checked_add(last_row)?
            .checked_add(self.row_bytes())
    }

    /// 缓冲（已按 chunk 的有效范围截好）装不装得下这一帧。
    pub(super) fn check(&self, available: usize) -> Result<(), FrameError> {
        match self.needed() {
            Some(needed) if needed <= available => Ok(()),
            needed => Err(FrameError::Truncated {
                needed: needed.unwrap_or(usize::MAX),
                available,
            }),
        }
    }
}

/// 把缓冲里的各行拷成紧凑排列放进 `out`（复用它的容量）。校验不过时 `out` 原样不动。
pub(super) fn pack_rows(
    src: &[u8],
    geometry: &FrameGeometry,
    out: &mut Vec<u8>,
) -> Result<(), FrameError> {
    geometry.check(src.len())?;
    let row_bytes = geometry.row_bytes();
    out.clear();
    out.reserve(row_bytes * geometry.height as usize);
    for row in 0..geometry.height as usize {
        let start = geometry.offset + row * geometry.stride;
        out.extend_from_slice(&src[start..start + row_bytes]);
    }
    Ok(())
}

/// 紧凑排列的一帧转成 RGBA；长度对不上时返回空。alpha 一律置不透明：屏幕和窗口画面本来就是
/// 不透明的，带 alpha 的格式里该字节常是 0 或未定义，照搬会让预览变透明、比对出假差异。
pub(super) fn to_rgba(
    layout: PixelLayout,
    width: u32,
    height: u32,
    packed: &[u8],
) -> Option<image::RgbaImage> {
    let expected = (width as usize)
        .checked_mul(height as usize)?
        .checked_mul(BYTES_PER_PIXEL)?;
    if packed.len() != expected {
        return None;
    }
    let [r, g, b] = layout.rgb_offsets();
    let mut rgba = Vec::with_capacity(expected);
    for px in packed.chunks_exact(BYTES_PER_PIXEL) {
        rgba.extend_from_slice(&[px[r], px[g], px[b], OPAQUE]);
    }
    image::RgbaImage::from_raw(width, height, rgba)
}

#[cfg(test)]
mod tests;
