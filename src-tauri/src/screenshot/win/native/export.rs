//! 交结果：用离屏的 WIC 位图渲染目标，照屏上同一套绘制指令把选区画成位图，再编 PNG。

use image::codecs::png::{FilterType, PngEncoder};
use image::{ColorType, ImageEncoder};
use windows::Win32::Graphics::Direct2D::Common::{D2D1_ALPHA_MODE_PREMULTIPLIED, D2D_SIZE_U};
use windows::Win32::Graphics::Imaging::{GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnLoad};

use super::constants::{BYTES_PER_PIXEL, PNG_COMPRESSION};
use super::d2d::{frame_bitmap, solid_brush, target_properties, Canvas, Graphics};
use super::draw::paint;
use crate::screenshot::engine::geometry::Rect;
use crate::screenshot::engine::painter::DrawOp;

/// 选区画好的像素：BGRA（不透明），行紧排。
pub(super) struct Exported {
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) bgra: Vec<u8>,
}

/// 冻结帧（整屏 BGRA，`frame_width` 宽）里 `selection` 那块，叠上 `ops` 画出来。
/// `ops` 的坐标以选区左上角为原点（[`crate::screenshot::engine::scene::export`]）。
pub(super) fn render(
    gfx: &Graphics,
    frame: &[u8],
    frame_width: u32,
    selection: Rect,
    ops: &[DrawOp],
) -> Result<Exported, String> {
    let (width, height) = (
        u32::try_from(selection.width).map_err(|_| "empty selection")?,
        u32::try_from(selection.height).map_err(|_| "empty selection")?,
    );
    let pitch = frame_width as usize * BYTES_PER_PIXEL;
    let start = frame_offset(selection, pitch).ok_or("selection outside the frame")?;
    let needed = (height as usize).saturating_sub(1) * pitch + width as usize * BYTES_PER_PIXEL;
    let source = frame
        .get(start..)
        .filter(|rest| rest.len() >= needed)
        .ok_or("selection outside the frame")?;
    let out_stride = width as usize * BYTES_PER_PIXEL;
    let mut bgra = vec![0u8; out_stride * height as usize];
    let size = D2D_SIZE_U { width, height };
    // SAFETY: 位图、渲染目标都是本函数里建的局部对象；`source` 已核过覆盖整块选区；
    // `bgra` 正好是 width × height × 4 字节。
    unsafe {
        let bitmap = gfx
            .wic
            .CreateBitmap(
                width,
                height,
                &GUID_WICPixelFormat32bppPBGRA,
                WICBitmapCacheOnLoad,
            )
            .map_err(|error| error.to_string())?;
        let target = gfx
            .d2d
            .CreateWicBitmapRenderTarget(&bitmap, &target_properties(D2D1_ALPHA_MODE_PREMULTIPLIED))
            .map_err(|error| error.to_string())?;
        let pitch = u32::try_from(pitch).map_err(|_| "frame too wide")?;
        let frame =
            frame_bitmap(&target, size, source, pitch).map_err(|error| error.to_string())?;
        let brush = solid_brush(&target).map_err(|error| error.to_string())?;
        let canvas = Canvas {
            frame: &frame,
            origin: (selection.x, selection.y),
            brush: &brush,
        };
        paint(&target, gfx, &canvas, ops).map_err(|error| error.to_string())?;
        let stride = u32::try_from(out_stride).map_err(|_| "selection too wide")?;
        bitmap
            .CopyPixels(std::ptr::null(), stride, &mut bgra)
            .map_err(|error| error.to_string())?;
    }
    Ok(Exported {
        width,
        height,
        bgra,
    })
}

/// 选区左上角在整帧里的字节偏移；坐标为负时返回 `None`。
fn frame_offset(selection: Rect, pitch: usize) -> Option<usize> {
    let x = usize::try_from(selection.x).ok()?;
    let y = usize::try_from(selection.y).ok()?;
    Some(y * pitch + x * BYTES_PER_PIXEL)
}

/// 编 PNG（RGB，不带 alpha：冻结帧本来就不透明）。
pub(super) fn encode_png(image: &Exported) -> Result<Vec<u8>, String> {
    let rgb = bgra_to_rgb(&image.bgra);
    let mut png = Vec::new();
    PngEncoder::new_with_quality(&mut png, PNG_COMPRESSION, FilterType::Adaptive)
        .write_image(&rgb, image.width, image.height, ColorType::Rgb8)
        .map_err(|error| error.to_string())?;
    Ok(png)
}

/// BGRA → RGB（丢掉 alpha）。
fn bgra_to_rgb(bgra: &[u8]) -> Vec<u8> {
    const RGB_BYTES: usize = 3;
    const BLUE: usize = 0;
    const GREEN: usize = 1;
    const RED: usize = 2;
    let mut rgb = Vec::with_capacity(bgra.len() / BYTES_PER_PIXEL * RGB_BYTES);
    for pixel in bgra.chunks_exact(BYTES_PER_PIXEL) {
        rgb.extend_from_slice(&[pixel[RED], pixel[GREEN], pixel[BLUE]]);
    }
    rgb
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bgra_becomes_rgb_without_alpha() {
        assert_eq!(
            bgra_to_rgb(&[1, 2, 3, 255, 4, 5, 6, 0]),
            vec![3, 2, 1, 6, 5, 4]
        );
    }

    #[test]
    fn offset_points_at_the_selection_corner() {
        let rect = Rect {
            x: 2,
            y: 3,
            width: 1,
            height: 1,
        };
        assert_eq!(frame_offset(rect, 40), Some(3 * 40 + 2 * 4));
        assert_eq!(frame_offset(Rect { x: -1, ..rect }, 40), None);
    }

    #[test]
    fn encodes_a_png_with_the_selection_size() {
        let image = Exported {
            width: 2,
            height: 1,
            bgra: vec![0, 0, 255, 255, 255, 0, 0, 255],
        };
        let png = encode_png(&image).unwrap();
        let decoded = image::load_from_memory(&png).unwrap().to_rgb8();
        assert_eq!(decoded.dimensions(), (2, 1));
        assert_eq!(decoded.as_raw(), &vec![255, 0, 0, 0, 0, 255]);
    }
}
