//! 线和圆：[`DrawOp::Path`] 用路径几何 + 缓存的线型描边，[`DrawOp::Circle`] 用椭圆。
//!
//! [`DrawOp::Path`]: crate::screenshot::engine::painter::DrawOp::Path
//! [`DrawOp::Circle`]: crate::screenshot::engine::painter::DrawOp::Circle

use std::cell::RefCell;

use windows::core::Result;
use windows::Win32::Graphics::Direct2D::Common::{
    D2D1_FIGURE_BEGIN_HOLLOW, D2D1_FIGURE_END_CLOSED, D2D1_FIGURE_END_OPEN, D2D_SIZE_F,
};
use windows::Win32::Graphics::Direct2D::{
    ID2D1Factory, ID2D1PathGeometry, ID2D1RenderTarget, ID2D1SolidColorBrush, ID2D1StrokeStyle,
    D2D1_ARC_SEGMENT, D2D1_ARC_SIZE_SMALL, D2D1_CAP_STYLE_FLAT, D2D1_CAP_STYLE_ROUND,
    D2D1_DASH_STYLE_CUSTOM, D2D1_DASH_STYLE_SOLID, D2D1_ELLIPSE, D2D1_LINE_JOIN_MITER,
    D2D1_LINE_JOIN_ROUND, D2D1_STROKE_STYLE_PROPERTIES, D2D1_SWEEP_DIRECTION_CLOCKWISE,
    D2D1_SWEEP_DIRECTION_COUNTER_CLOCKWISE,
};

use super::d2d::{tint, Graphics};
use crate::screenshot::engine::painter::{Color, Figure, LineStyle, Segment};

/// 尖角的斜接上限：和 Canvas `miterLimit` 的默认值一致，导出和网页版画出来的角一样。
const MITER_LIMIT: f32 = 10.0;
const NO_DASH_OFFSET: f32 = 0.0;
/// 圆弧都是正圆，不旋转。
const NO_ROTATION: f32 = 0.0;
/// 只借 `D2D1_ELLIPSE` 的点，半径不用。
const POINT_ONLY: f32 = 0.0;
/// 线型缓存上限：正常只有圆头实线、平头实线、虚线框几种；超了（缩放比例反复变）清空重来。
const STROKE_CACHE_LIMIT: usize = 16;

/// 一种线型的键：圆头与否 + 按线宽换算后的虚线段长。
type StrokeKey = (bool, Option<[f32; 2]>);

/// 线型缓存。线型是工厂资源，和渲染目标无关，目标重建也不用重建它。
#[derive(Default)]
pub(super) struct Strokes {
    cache: RefCell<Vec<(StrokeKey, ID2D1StrokeStyle)>>,
}

impl Strokes {
    fn get(
        &self,
        factory: &ID2D1Factory,
        style: LineStyle,
        width: f32,
    ) -> Result<ID2D1StrokeStyle> {
        // D2D 的虚线段长以线宽为单位，引擎给的是坐标单位，这里换算。
        let dashes = style.dash.map(|(on, off)| {
            let unit = width.max(f32::EPSILON);
            [on / unit, off / unit]
        });
        let key = (style.round, dashes);
        let mut cache = self.cache.borrow_mut();
        if let Some((_, stroke)) = cache.iter().find(|(cached, _)| *cached == key) {
            return Ok(stroke.clone());
        }
        let cap = if style.round {
            D2D1_CAP_STYLE_ROUND
        } else {
            D2D1_CAP_STYLE_FLAT
        };
        let props = D2D1_STROKE_STYLE_PROPERTIES {
            startCap: cap,
            endCap: cap,
            // 虚线每段平头：段长就是给的长度，不被圆头拉长。
            dashCap: D2D1_CAP_STYLE_FLAT,
            lineJoin: if style.round {
                D2D1_LINE_JOIN_ROUND
            } else {
                D2D1_LINE_JOIN_MITER
            },
            miterLimit: MITER_LIMIT,
            dashStyle: if dashes.is_some() {
                D2D1_DASH_STYLE_CUSTOM
            } else {
                D2D1_DASH_STYLE_SOLID
            },
            dashOffset: NO_DASH_OFFSET,
        };
        let pattern = dashes.as_ref().map(<[f32; 2]>::as_slice);
        // SAFETY: 属性结构和虚线数组在调用期间有效。
        let stroke = unsafe { factory.CreateStrokeStyle(&props, pattern)? };
        if cache.len() >= STROKE_CACHE_LIMIT {
            cache.clear();
        }
        cache.push((key, stroke.clone()));
        Ok(stroke)
    }
}

/// 描一组线。画刷由调用方先换好颜色。
pub(super) fn stroke_path(
    target: &ID2D1RenderTarget,
    gfx: &Graphics,
    figures: &[Figure],
    width: f32,
    style: LineStyle,
    brush: &ID2D1SolidColorBrush,
) -> Result<()> {
    if figures.is_empty() {
        return Ok(());
    }
    let geometry = path_geometry(&gfx.d2d, figures)?;
    let stroke = gfx.strokes.get(&gfx.d2d, style, width)?;
    // SAFETY: 几何、画刷、线型都是本线程的有效对象；本线程独占渲染目标。
    unsafe { target.DrawGeometry(&geometry, brush, width, &stroke) };
    Ok(())
}

/// 先填后描（和 Canvas 的 fill → stroke 顺序一致：描边压在填充上）。
pub(super) fn circle(
    target: &ID2D1RenderTarget,
    brush: &ID2D1SolidColorBrush,
    center: (f32, f32),
    radius: f32,
    fill: Option<Color>,
    stroke: Option<(Color, f32)>,
) {
    let shape = ellipse(center.0, center.1, radius);
    // SAFETY: 椭圆结构在调用期间有效；本线程独占渲染目标和画刷。
    unsafe {
        if let Some(color) = fill {
            target.FillEllipse(&shape, tint(brush, color));
        }
        if let Some((color, width)) = stroke {
            target.DrawEllipse(&shape, tint(brush, color), width, None::<&ID2D1StrokeStyle>);
        }
    }
}

fn path_geometry(factory: &ID2D1Factory, figures: &[Figure]) -> Result<ID2D1PathGeometry> {
    // SAFETY: 几何和写入口都是本函数里建的；写入口关闭之后几何才拿去画。
    unsafe {
        let geometry = factory.CreatePathGeometry()?;
        let sink = geometry.Open()?;
        for figure in figures {
            let (x, y) = figure.start;
            sink.BeginFigure(ellipse(x, y, POINT_ONLY).point, D2D1_FIGURE_BEGIN_HOLLOW);
            for segment in &figure.segments {
                match *segment {
                    Segment::Line { x, y } => sink.AddLine(ellipse(x, y, POINT_ONLY).point),
                    Segment::Arc {
                        x,
                        y,
                        radius,
                        clockwise,
                    } => sink.AddArc(&D2D1_ARC_SEGMENT {
                        point: ellipse(x, y, POINT_ONLY).point,
                        size: D2D_SIZE_F {
                            width: radius,
                            height: radius,
                        },
                        rotationAngle: NO_ROTATION,
                        // D2D 和屏幕一样 y 向下，顺逆时针和引擎的约定直接对上。
                        sweepDirection: if clockwise {
                            D2D1_SWEEP_DIRECTION_CLOCKWISE
                        } else {
                            D2D1_SWEEP_DIRECTION_COUNTER_CLOCKWISE
                        },
                        arcSize: D2D1_ARC_SIZE_SMALL,
                    }),
                }
            }
            sink.EndFigure(if figure.closed {
                D2D1_FIGURE_END_CLOSED
            } else {
                D2D1_FIGURE_END_OPEN
            });
        }
        sink.Close()?;
        Ok(geometry)
    }
}

/// 以 `(x, y)` 为圆心的正圆。windows 0.61 的点类型在 windows-numerics 里、没有再导出，
/// 为一个类型名不加依赖：借 `D2D1_ELLIPSE.point` 的字段类型来造点，别处要点时取它的 `.point`。
fn ellipse(x: f32, y: f32, radius: f32) -> D2D1_ELLIPSE {
    let mut point = D2D1_ELLIPSE::default().point;
    point.X = x;
    point.Y = y;
    D2D1_ELLIPSE {
        point,
        radiusX: radius,
        radiusY: radius,
    }
}
