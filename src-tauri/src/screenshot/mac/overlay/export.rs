//! 导出：把选区连同标注画进离屏 BGRA 位图（和屏上同一份绘制代码），再编成 PNG。
//! 画在主线程（要 AppKit 画字），编码在阻塞线程池（4K 整屏要上百毫秒）。

use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ColorType, ImageEncoder};
use objc2_app_kit::NSGraphicsContext;
use objc2_core_graphics::CGContext;

use super::super::capture::{bitmap_context, BYTES_PER_PIXEL};
use super::draw;
use super::frame::Frame;
use super::text::Text;
use crate::screenshot::engine::geometry::Rect;
use crate::screenshot::engine::painter::DrawOp;

/// 结果 PNG 用快速压缩：交结果在用户等待的路径上（同 Windows 版）。
const PNG_COMPRESSION: CompressionType = CompressionType::Fast;

/// 导出好的选区像素（不透明 BGRA，行紧排，左上为原点）。
pub(super) struct Exported {
    pub(super) bgra: Vec<u8>,
    pub(super) width: u32,
    pub(super) height: u32,
}

/// 画选区。`ops` 是 `scene::export` 给的指令（坐标以选区左上为原点；冻结帧的源矩形是整屏坐标）。
pub(super) fn render(
    frame: &Frame,
    text: &Text,
    selection: Rect,
    ops: &[DrawOp],
) -> Result<Exported, String> {
    let width = u32::try_from(selection.width).map_err(|_| "selection has no width")?;
    let height = u32::try_from(selection.height).map_err(|_| "selection has no height")?;
    if width == 0 || height == 0 {
        return Err("selection is empty".to_owned());
    }
    let (w, h) = (width as usize, height as usize);
    let mut bgra = vec![0u8; w * h * BYTES_PER_PIXEL];
    {
        let ctx = bitmap_context(&mut bgra, w, h)?;
        // 位图上下文默认 y 向上：翻成 y 向下，和屏上视图（翻转视图）同一套坐标。
        CGContext::translate_ctm(Some(&ctx), 0.0, h as f64);
        CGContext::scale_ctm(Some(&ctx), 1.0, -1.0);
        let graphics = NSGraphicsContext::graphicsContextWithCGContext_flipped(&ctx, true);
        NSGraphicsContext::saveGraphicsState_class();
        NSGraphicsContext::setCurrentContext(Some(&graphics));
        draw::paint(&ctx, frame, text, ops);
        NSGraphicsContext::restoreGraphicsState_class();
    }
    Ok(Exported {
        bgra,
        width,
        height,
    })
}

/// 编 PNG（RGB，不带 alpha：截图本来不透明）。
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
    let mut rgb = Vec::with_capacity(bgra.len() / BYTES_PER_PIXEL * 3);
    for pixel in bgra.chunks_exact(BYTES_PER_PIXEL) {
        rgb.extend_from_slice(&[pixel[2], pixel[1], pixel[0]]);
    }
    rgb
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screenshot::engine::geometry::RectF;
    use crate::screenshot::engine::painter::Color;

    #[test]
    fn bgra_becomes_rgb_without_alpha() {
        assert_eq!(
            bgra_to_rgb(&[1, 2, 3, 255, 4, 5, 6, 0]),
            vec![3, 2, 1, 6, 5, 4]
        );
    }

    /// 2×2 的帧：左上红、右上绿、左下蓝、右下白。
    fn frame() -> Frame {
        let bgra = vec![
            0, 0, 255, 255, 0, 255, 0, 255, // 第一行：红、绿
            255, 0, 0, 255, 255, 255, 255, 255, // 第二行：蓝、白
        ];
        Frame::new(bgra, 2, 2).unwrap()
    }

    #[test]
    fn the_selection_is_exported_upright_and_one_to_one() {
        let selection = Rect {
            x: 1,
            y: 0,
            width: 1,
            height: 2,
        };
        let ops = vec![DrawOp::FrozenFrame {
            src: selection,
            dst: Rect {
                x: 0,
                y: 0,
                ..selection
            },
        }];
        let out = render(&frame(), &Text::default(), selection, &ops).unwrap();
        assert_eq!((out.width, out.height), (1, 2));
        // 上绿下白：没上下颠倒。
        assert_eq!(out.bgra, vec![0, 255, 0, 255, 255, 255, 255, 255]);
    }

    #[test]
    fn annotations_are_drawn_top_down() {
        let selection = Rect {
            x: 0,
            y: 0,
            width: 2,
            height: 2,
        };
        let ops = vec![
            DrawOp::FrozenFrame {
                src: selection,
                dst: selection,
            },
            DrawOp::FillRect {
                rect: RectF {
                    x: 0.0,
                    y: 0.0,
                    width: 2.0,
                    height: 1.0,
                },
                color: Color::rgb(0, 0, 0),
            },
        ];
        let out = render(&frame(), &Text::default(), selection, &ops).unwrap();
        // 第一行被涂黑，第二行还是蓝、白。
        assert_eq!(&out.bgra[..8], &[0, 0, 0, 255, 0, 0, 0, 255]);
        assert_eq!(&out.bgra[8..], &[255, 0, 0, 255, 255, 255, 255, 255]);
        let png = encode_png(&out).unwrap();
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G']));
    }

    /// 文字不能上下颠倒：「T」上半的墨比下半多（横在上面）。
    #[test]
    fn text_is_exported_upright() {
        let side = 48;
        let bgra = vec![0u8; side * side * BYTES_PER_PIXEL];
        let frame = Frame::new(bgra, side as u32, side as u32).unwrap();
        let selection = Rect {
            x: 0,
            y: 0,
            width: side as i32,
            height: side as i32,
        };
        let ops = vec![
            DrawOp::FrozenFrame {
                src: selection,
                dst: selection,
            },
            DrawOp::Text {
                text: "T".to_owned(),
                rect: RectF {
                    x: 0.0,
                    y: 0.0,
                    width: side as f32,
                    height: side as f32,
                },
                size: 40.0,
                weight: 700,
                color: Color::rgb(255, 255, 255),
            },
        ];
        let out = render(&frame, &Text::default(), selection, &ops).unwrap();
        let ink = |rows: std::ops::Range<usize>| -> u64 {
            rows.flat_map(|row| {
                let start = row * side * BYTES_PER_PIXEL;
                out.bgra[start..start + side * BYTES_PER_PIXEL]
                    .chunks_exact(BYTES_PER_PIXEL)
                    .map(|pixel| u64::from(pixel[1]))
                    .collect::<Vec<_>>()
            })
            .sum()
        };
        let (top, bottom) = (ink(0..side / 2), ink(side / 2..side));
        assert!(top > 0 && bottom > 0, "text not drawn: {top} / {bottom}");
        assert!(top > bottom, "text upside down: top {top}, bottom {bottom}");
    }
}
