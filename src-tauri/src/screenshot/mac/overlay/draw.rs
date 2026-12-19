//! 按顺序执行 [`DrawOp`]：屏上视图的 drawRect 和导出用的离屏位图走同一份代码，导出的像素和
//! 屏上看到的一致（同 Windows 版 `draw.rs`）。调用方先把坐标系翻成 y 向下、单位是物理像素，
//! 并让对应的 `NSGraphicsContext` 成为当前上下文（文字要它）。

use objc2_core_foundation::{CGFloat, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGContext, CGImage, CGInterpolationQuality};

use super::frame::Frame;
use super::shapes::{self, cg_rect};
use super::text::Text;
use crate::screenshot::engine::geometry::{Rect, RectF};
use crate::screenshot::engine::painter::DrawOp;

/// 画一帧。剪裁栈不平（指令中途结束）时在末尾一并弹掉。
pub(super) fn paint(ctx: &CGContext, frame: &Frame, text: &Text, ops: &[DrawOp]) {
    CGContext::save_g_state(Some(ctx));
    // 冻结帧 1:1、放大镜都要像素格子清楚：最近邻。
    CGContext::set_interpolation_quality(Some(ctx), CGInterpolationQuality::None);
    let mut clips = 0usize;
    for op in ops {
        draw_op(ctx, frame, text, op, &mut clips);
    }
    for _ in 0..clips {
        CGContext::restore_g_state(Some(ctx));
    }
    CGContext::restore_g_state(Some(ctx));
}

fn draw_op(ctx: &CGContext, frame: &Frame, text: &Text, op: &DrawOp, clips: &mut usize) {
    match op {
        DrawOp::FrozenFrame { src, dst } => draw_frame(ctx, frame, *src, dst.to_f()),
        DrawOp::ZoomedFrame { src, dst } => draw_frame(ctx, frame, *src, *dst),
        DrawOp::FillRect { rect, color } => {
            shapes::fill(ctx, *color);
            CGContext::fill_rect(Some(ctx), cg_rect(*rect));
        }
        DrawOp::StrokeRect { rect, width, color } => {
            shapes::stroke(ctx, *color, *width);
            CGContext::stroke_rect_with_width(Some(ctx), cg_rect(*rect), CGFloat::from(*width));
        }
        DrawOp::RoundedRect {
            rect,
            radius,
            fill,
            stroke,
        } => shapes::rounded_rect(ctx, *rect, *radius, *fill, *stroke),
        DrawOp::Text {
            text: value,
            rect,
            size,
            weight,
            color,
        } => text.draw_centered(value, *rect, *size, *weight, *color),
        DrawOp::Path {
            figures,
            width,
            color,
            style,
        } => shapes::stroke_path(ctx, figures, *width, *color, *style),
        DrawOp::Circle {
            center,
            radius,
            fill,
            stroke,
        } => shapes::circle(ctx, *center, *radius, *fill, *stroke),
        // 剪裁按像素边界：选区里的标注边缘和选区边缘严丝合缝。
        DrawOp::PushClip { rect } => {
            CGContext::save_g_state(Some(ctx));
            CGContext::clip_to_rect(Some(ctx), cg_rect(*rect));
            *clips += 1;
        }
        DrawOp::PopClip => {
            if *clips > 0 {
                CGContext::restore_g_state(Some(ctx));
                *clips -= 1;
            }
        }
    }
}

/// 冻结帧的 `src` 那块（整屏像素）画到 `dst`。坐标系是 y 向下的，而 CGImage 按 y 向上画，
/// 局部再翻一次，图才是正的。
fn draw_frame(ctx: &CGContext, frame: &Frame, src: Rect, dst: RectF) {
    let Some(image) = frame.crop(src) else {
        return;
    };
    CGContext::save_g_state(Some(ctx));
    CGContext::translate_ctm(
        Some(ctx),
        f64::from(dst.x),
        f64::from(dst.y) + f64::from(dst.height),
    );
    CGContext::scale_ctm(Some(ctx), 1.0, -1.0);
    let rect = CGRect::new(
        CGPoint::new(0.0, 0.0),
        CGSize::new(f64::from(dst.width), f64::from(dst.height)),
    );
    CGContext::draw_image(Some(ctx), rect, Some::<&CGImage>(&image));
    CGContext::restore_g_state(Some(ctx));
}
