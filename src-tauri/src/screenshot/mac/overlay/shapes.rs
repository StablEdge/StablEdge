//! 线、圆、圆角矩形（CoreGraphics 路径）。坐标系已由调用方翻成 y 向下的物理像素。

use objc2_core_foundation::{CGFloat, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGColor, CGContext, CGLineCap, CGLineJoin, CGPath};

use super::arc::arc_to_cubics;
use crate::screenshot::engine::geometry::RectF;
use crate::screenshot::engine::painter::{Color, Figure, LineStyle, Segment};

/// 尖角的斜接上限：和 Canvas `miterLimit` 的默认值一致（同 Windows 版）。
const MITER_LIMIT: CGFloat = 10.0;
/// 虚线从段首开始。
const DASH_PHASE: CGFloat = 0.0;

pub(super) fn cg_color(color: Color) -> objc2_core_foundation::CFRetained<CGColor> {
    let channel = |value: u8| CGFloat::from(value) / 255.0;
    CGColor::new_srgb(
        channel(color.r),
        channel(color.g),
        channel(color.b),
        CGFloat::from(color.a.clamp(0.0, 1.0)),
    )
}

pub(super) fn cg_rect(rect: RectF) -> CGRect {
    CGRect::new(
        CGPoint::new(f64::from(rect.x), f64::from(rect.y)),
        CGSize::new(f64::from(rect.width), f64::from(rect.height)),
    )
}

pub(super) fn fill(ctx: &CGContext, color: Color) {
    CGContext::set_fill_color_with_color(Some(ctx), Some(&cg_color(color)));
}

/// 描边颜色与线宽；线型（端头、拐角、虚线）另设。
pub(super) fn stroke(ctx: &CGContext, color: Color, width: f32) {
    CGContext::set_stroke_color_with_color(Some(ctx), Some(&cg_color(color)));
    CGContext::set_line_width(Some(ctx), CGFloat::from(width));
}

/// 描一组线。
pub(super) fn stroke_path(
    ctx: &CGContext,
    figures: &[Figure],
    width: f32,
    color: Color,
    style: LineStyle,
) {
    if figures.is_empty() {
        return;
    }
    CGContext::save_g_state(Some(ctx));
    CGContext::begin_path(Some(ctx));
    for figure in figures {
        add_figure(ctx, figure);
    }
    stroke(ctx, color, width);
    // CoreGraphics 的虚线每段用同一种端头：有虚线时一律平头（引擎的虚线都要平头段）。
    let round = style.round && style.dash.is_none();
    CGContext::set_line_cap(
        Some(ctx),
        if round {
            CGLineCap::Round
        } else {
            CGLineCap::Butt
        },
    );
    CGContext::set_line_join(
        Some(ctx),
        if style.round {
            CGLineJoin::Round
        } else {
            CGLineJoin::Miter
        },
    );
    CGContext::set_miter_limit(Some(ctx), MITER_LIMIT);
    if let Some((on, off)) = style.dash {
        // 段长以坐标为单位（和引擎一致，不用按线宽换算）。
        let lengths = [CGFloat::from(on), CGFloat::from(off)];
        // SAFETY: 数组在调用期间有效，长度就是 2。
        unsafe { CGContext::set_line_dash(Some(ctx), DASH_PHASE, lengths.as_ptr(), lengths.len()) };
    }
    CGContext::stroke_path(Some(ctx));
    CGContext::restore_g_state(Some(ctx));
}

fn add_figure(ctx: &CGContext, figure: &Figure) {
    let (x, y) = figure.start;
    let mut at = (f64::from(x), f64::from(y));
    CGContext::move_to_point(Some(ctx), at.0, at.1);
    for segment in &figure.segments {
        match *segment {
            Segment::Line { x, y } => {
                at = (f64::from(x), f64::from(y));
                CGContext::add_line_to_point(Some(ctx), at.0, at.1);
            }
            Segment::Arc {
                x,
                y,
                radius,
                clockwise,
            } => {
                let to = (f64::from(x), f64::from(y));
                let cubics = arc_to_cubics(at, to, f64::from(radius), clockwise);
                if cubics.is_empty() {
                    CGContext::add_line_to_point(Some(ctx), to.0, to.1);
                }
                for cubic in cubics {
                    CGContext::add_curve_to_point(
                        Some(ctx),
                        cubic.c1.0,
                        cubic.c1.1,
                        cubic.c2.0,
                        cubic.c2.1,
                        cubic.to.0,
                        cubic.to.1,
                    );
                }
                at = to;
            }
        }
    }
    if figure.closed {
        CGContext::close_path(Some(ctx));
    }
}

/// 先填后描（同 Canvas 的 fill → stroke 顺序：描边压在填充上）。描边居中在圆周上。
pub(super) fn circle(
    ctx: &CGContext,
    center: (f32, f32),
    radius: f32,
    fill_color: Option<Color>,
    stroke_with: Option<(Color, f32)>,
) {
    let rect = cg_rect(RectF {
        x: center.0 - radius,
        y: center.1 - radius,
        width: radius * 2.0,
        height: radius * 2.0,
    });
    if let Some(color) = fill_color {
        fill(ctx, color);
        CGContext::fill_ellipse_in_rect(Some(ctx), rect);
    }
    if let Some((color, width)) = stroke_with {
        stroke(ctx, color, width);
        CGContext::stroke_ellipse_in_rect(Some(ctx), rect);
    }
}

/// 圆角矩形先填后描。半径超过短边一半时收到一半（CoreGraphics 对超出的半径直接断言失败）。
pub(super) fn rounded_rect(
    ctx: &CGContext,
    rect: RectF,
    radius: f32,
    fill_color: Color,
    stroke_with: Option<(Color, f32)>,
) {
    if rect.width <= 0.0 || rect.height <= 0.0 {
        return;
    }
    let radius = f64::from(radius.max(0.0).min(rect.width / 2.0).min(rect.height / 2.0));
    // SAFETY: 不带变换（空指针）；半径已收在合法范围内。
    let path =
        unsafe { CGPath::with_rounded_rect(cg_rect(rect), radius, radius, std::ptr::null()) };
    fill(ctx, fill_color);
    CGContext::begin_path(Some(ctx));
    CGContext::add_path(Some(ctx), Some(&path));
    CGContext::fill_path(Some(ctx));
    if let Some((color, width)) = stroke_with {
        stroke(ctx, color, width);
        CGContext::begin_path(Some(ctx));
        CGContext::add_path(Some(ctx), Some(&path));
        CGContext::stroke_path(Some(ctx));
    }
}
