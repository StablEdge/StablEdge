//! X 服务器给的 ZPixmap 像素 → `image::RgbaImage`，以及取帧结果的裁剪与补边。纯函数，不碰连接。
//!
//! 每个像素占 `bits_per_pixel` 位（16 / 24 / 32），按服务器的 `image_byte_order` 排字节；每行补齐到
//! `scanline_pad` 位。颜色按 visual 的三个掩码取出再拉伸到 8 位。深度 32 的 ARGB 窗口高 8 位是 alpha，
//! 合成器里常是预乘的，盯画面只比亮度，统一当不透明处理（alpha 一律 255）。

use image::RgbaImage;

/// 一种像素排法：来自 setup 的 pixmap format（位宽、行对齐）、字节序，加上 visual 的颜色掩码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct PixelLayout {
    pub bits_per_pixel: u8,
    pub scanline_pad: u8,
    pub msb_first: bool,
    pub red_mask: u32,
    pub green_mask: u32,
    pub blue_mask: u32,
}

impl PixelLayout {
    /// 一行占多少字节（含行尾补齐）。
    pub(super) fn stride(&self, width: u32) -> usize {
        let pad = u64::from(self.scanline_pad.max(8));
        let bits = u64::from(width) * u64::from(self.bits_per_pixel);
        (bits.div_ceil(pad) * pad / 8) as usize
    }

    /// 最常见的排法：32 位、小端、掩码正好是 R=0xff0000 G=0xff00 B=0xff，内存里就是 BGRx。
    fn is_bgrx(&self) -> bool {
        self.bits_per_pixel == 32
            && !self.msb_first
            && self.red_mask == 0x00ff_0000
            && self.green_mask == 0x0000_ff00
            && self.blue_mask == 0x0000_00ff
    }
}

/// 一帧最多多少像素：16384 × 16384（RGBA 1 GiB）。X 服务器的屏幕上限一般就是 16384 见方。
pub(super) const MAX_PIXELS: u64 = 16384 * 16384;

/// 掩码 → （右移位数, 位数）。掩码为 0 时位数为 0。
fn mask_shape(mask: u32) -> (u32, u32) {
    if mask == 0 {
        return (0, 0);
    }
    let shift = mask.trailing_zeros();
    (shift, (mask >> shift).trailing_ones())
}

/// 把 `bits` 位的分量拉伸到 0..=255。
fn scale_to_u8(value: u32, bits: u32) -> u8 {
    match bits {
        0 => 0,
        8 => value as u8,
        b if b > 8 => (value >> (b - 8)) as u8,
        b => ((value * 255) / ((1u32 << b) - 1)) as u8,
    }
}

fn read_pixel(bytes: &[u8], msb_first: bool) -> u32 {
    let mut value = 0u32;
    if msb_first {
        for &b in bytes {
            value = (value << 8) | u32::from(b);
        }
    } else {
        for &b in bytes.iter().rev() {
            value = (value << 8) | u32::from(b);
        }
    }
    value
}

/// ZPixmap 数据转 RGBA。数据比 `stride × height` 短时报错（服务器回包被截断）。
pub(super) fn to_rgba(
    data: &[u8],
    width: u32,
    height: u32,
    layout: &PixelLayout,
) -> Result<RgbaImage, String> {
    let bpp = usize::from(layout.bits_per_pixel);
    if !matches!(bpp, 16 | 24 | 32) {
        return Err(format!("unsupported bits per pixel: {bpp}"));
    }
    if width == 0 || height == 0 {
        return Err(format!("empty image: {width}x{height}"));
    }
    // X 的宽高是 u16，理论上限 65535² 像素；超过 MAX_PIXELS 的不分配，直接报错。
    let pixels = u64::from(width) * u64::from(height);
    if pixels > MAX_PIXELS {
        return Err(format!("image too large: {width}x{height}"));
    }
    let stride = layout.stride(width);
    let need = stride
        .checked_mul(height as usize)
        .ok_or_else(|| format!("image size overflow: {width}x{height}"))?;
    if data.len() < need {
        return Err(format!(
            "image data too short: {} bytes, need {need} ({width}x{height}, stride {stride})",
            data.len()
        ));
    }
    let bytes_pp = bpp / 8;
    let row_bytes = width as usize * bytes_pp;
    let mut out = Vec::with_capacity(pixels as usize * 4);
    if layout.is_bgrx() {
        for row in data[..need].chunks_exact(stride) {
            for px in row[..row_bytes].chunks_exact(4) {
                out.extend_from_slice(&[px[2], px[1], px[0], 255]);
            }
        }
    } else {
        let (rs, rb) = mask_shape(layout.red_mask);
        let (gs, gb) = mask_shape(layout.green_mask);
        let (bs, bb) = mask_shape(layout.blue_mask);
        for row in data[..need].chunks_exact(stride) {
            for px in row[..row_bytes].chunks_exact(bytes_pp) {
                let v = read_pixel(px, layout.msb_first);
                out.extend_from_slice(&[
                    scale_to_u8((v & layout.red_mask) >> rs, rb),
                    scale_to_u8((v & layout.green_mask) >> gs, gb),
                    scale_to_u8((v & layout.blue_mask) >> bs, bb),
                    255,
                ]);
            }
        }
    }
    RgbaImage::from_raw(width, height, out).ok_or_else(|| "rgba buffer size mismatch".to_owned())
}

/// 一块矩形（左上角加宽高，坐标可为负）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Area {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Area {
    pub(super) fn right(&self) -> i64 {
        i64::from(self.x) + i64::from(self.width)
    }

    pub(super) fn bottom(&self) -> i64 {
        i64::from(self.y) + i64::from(self.height)
    }

    /// 两块的交集；不相交返回 `None`。
    pub(super) fn intersect(&self, other: &Area) -> Option<Area> {
        let left = self.x.max(other.x);
        let top = self.y.max(other.y);
        let right = self.right().min(other.right());
        let bottom = self.bottom().min(other.bottom());
        if right <= i64::from(left) || bottom <= i64::from(top) {
            return None;
        }
        Some(Area {
            x: left,
            y: top,
            width: (right - i64::from(left)) as u32,
            height: (bottom - i64::from(top)) as u32,
        })
    }
}

/// 把截到的一块（`part` 是它在 `whole` 所在坐标系里的位置）贴进 `whole` 大小的黑底画布。
/// 窗口有一部分在屏幕外时用它补边，让同一目标每帧尺寸不变（变化检测按格子比，尺寸一变就重来）。
pub(super) fn place_on_canvas(whole: &Area, part: &Area, image: &RgbaImage) -> RgbaImage {
    let mut canvas = RgbaImage::from_pixel(whole.width, whole.height, image::Rgba([0, 0, 0, 255]));
    let dx = i64::from(part.x) - i64::from(whole.x);
    let dy = i64::from(part.y) - i64::from(whole.y);
    if dx >= 0 && dy >= 0 {
        image::imageops::replace(&mut canvas, image, dx, dy);
    }
    canvas
}
