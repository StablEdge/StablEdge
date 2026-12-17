//! 按顺序执行 [`DrawOp`]：屏上的 HWND 渲染目标和导出用的 WIC 位图渲染目标走同一份代码，
//! 导出的像素和屏上看到的一致。线和圆见 [`super::shapes`]。

use windows::core::Result;
use windows::Win32::Graphics::Direct2D::Common::D2D_RECT_F;
use windows::Win32::Graphics::Direct2D::{
    ID2D1RenderTarget, ID2D1StrokeStyle, D2D1_ANTIALIAS_MODE_ALIASED,
    D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR, D2D1_DRAW_TEXT_OPTIONS_NONE,
    D2D1_ROUNDED_RECT,
};
use windows::Win32::Graphics::DirectWrite::DWRITE_MEASURING_MODE_NATURAL;

use super::d2d::{d2d_rect, tint, Canvas, Graphics};
use super::shapes;
use crate::screenshot::engine::geometry::Rect;
use crate::screenshot::engine::painter::DrawOp;

/// 冻结帧不透明地画。
const OPAQUE: f32 = 1.0;

/// 画一帧。
pub(super) fn paint(
    target: &ID2D1RenderTarget,
    gfx: &Graphics,
    canvas: &Canvas<'_>,
    ops: &[DrawOp],
) -> Result<()> {
    // SAFETY: 本线程独占这个目标；BeginDraw / EndDraw 成对调用，中途出错也会 EndDraw。
    unsafe { target.BeginDraw() };
    let mut clips = 0usize;
    let drawn = ops
        .iter()
        .try_for_each(|op| draw_op(target, gfx, canvas, op, &mut clips));
    // 中途出错时剩下没配对的剪裁：弹掉，EndDraw 才不会因为剪裁栈不平再报一次错。
    for _ in 0..clips {
        // SAFETY: 和本次绘制里已推入的剪裁成对。
        unsafe { target.PopAxisAlignedClip() };
    }
    // SAFETY: 和上面的 BeginDraw 成对。
    let ended = unsafe { target.EndDraw(None, None) };
    ended.and(drawn)
}

/// 冻结帧里的 `src`（整屏坐标）换成 `canvas.frame` 位图里的矩形。
fn frame_source(canvas: &Canvas<'_>, src: Rect) -> D2D_RECT_F {
    let (origin_x, origin_y) = canvas.origin;
    d2d_rect(
        Rect {
            x: src.x - origin_x,
            y: src.y - origin_y,
            ..src
        }
        .to_f(),
    )
}

fn draw_op(
    target: &ID2D1RenderTarget,
    gfx: &Graphics,
    canvas: &Canvas<'_>,
    op: &DrawOp,
    clips: &mut usize,
) -> Result<()> {
    // SAFETY: 传入的矩形、字符串都是本函数里的局部值，调用期间有效；画刷和格式由 windows crate 管理。
    unsafe {
        match op {
            DrawOp::FrozenFrame { src, dst } => {
                target.DrawBitmap(
                    canvas.frame,
                    Some(&d2d_rect(dst.to_f())),
                    OPAQUE,
                    D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR,
                    Some(&frame_source(canvas, *src)),
                );
            }
            // 放大镜：同一张冻结帧位图最近邻放大，像素格子边界清晰、不另拷像素。
            DrawOp::ZoomedFrame { src, dst } => {
                target.DrawBitmap(
                    canvas.frame,
                    Some(&d2d_rect(*dst)),
                    OPAQUE,
                    D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR,
                    Some(&frame_source(canvas, *src)),
                );
            }
            DrawOp::FillRect { rect, color } => {
                target.FillRectangle(&d2d_rect(*rect), tint(canvas.brush, *color));
            }
            DrawOp::StrokeRect { rect, width, color } => {
                target.DrawRectangle(
                    &d2d_rect(*rect),
                    tint(canvas.brush, *color),
                    *width,
                    None::<&ID2D1StrokeStyle>,
                );
            }
            DrawOp::RoundedRect {
                rect,
                radius,
                fill,
                stroke,
            } => {
                let shape = D2D1_ROUNDED_RECT {
                    rect: d2d_rect(*rect),
                    radiusX: *radius,
                    radiusY: *radius,
                };
                target.FillRoundedRectangle(&shape, tint(canvas.brush, *fill));
                if let Some((color, width)) = stroke {
                    target.DrawRoundedRectangle(
                        &shape,
                        tint(canvas.brush, *color),
                        *width,
                        None::<&ID2D1StrokeStyle>,
                    );
                }
            }
            DrawOp::Text {
                text,
                rect,
                size,
                weight,
                color,
            } => {
                let format = gfx.text.format(*size, *weight)?;
                let wide: Vec<u16> = text.encode_utf16().collect();
                target.DrawText(
                    &wide,
                    &format,
                    &d2d_rect(*rect),
                    tint(canvas.brush, *color),
                    D2D1_DRAW_TEXT_OPTIONS_NONE,
                    DWRITE_MEASURING_MODE_NATURAL,
                );
            }
            DrawOp::Path {
                figures,
                width,
                color,
                style,
            } => {
                let brush = tint(canvas.brush, *color);
                shapes::stroke_path(target, gfx, figures, *width, *style, brush)?;
            }
            DrawOp::Circle {
                center,
                radius,
                fill,
                stroke,
            } => shapes::circle(target, canvas.brush, *center, *radius, *fill, *stroke),
            // 剪裁按像素边界、不做抗锯齿：选区里的标注边缘和选区边缘严丝合缝。
            DrawOp::PushClip { rect } => {
                target.PushAxisAlignedClip(&d2d_rect(*rect), D2D1_ANTIALIAS_MODE_ALIASED);
                *clips += 1;
            }
            DrawOp::PopClip => {
                if *clips > 0 {
                    target.PopAxisAlignedClip();
                    *clips -= 1;
                }
            }
        }
    }
    Ok(())
}
