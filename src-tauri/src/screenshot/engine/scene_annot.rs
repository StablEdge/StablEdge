//! 标注的绘制指令（移植 `renderAnnotations.ts`）：预览和导出共用，同一份标注数据、同一套格子，
//! 只差画布原点；全部裁剪到选区，画出框外的部分不显示也不导出。

use super::SceneContext;
use crate::screenshot::engine::annotation::{Annotation, Annotations};
use crate::screenshot::engine::constants::{
    css_to_px, ARROW_HEAD_ANGLE_RAD, ARROW_HEAD_LENGTH_RATIO, MOSAIC_BLOCK_PX,
    MOSAIC_BOX_DASH_CSS_PX, MOSAIC_BOX_OUTLINE, MOSAIC_BOX_OUTLINE_CSS_PX,
};
use crate::screenshot::engine::geometry::{is_empty_rect, normalize_rect, Point, Rect, RectF};
use crate::screenshot::engine::mosaic::{rect_cells, stroke_cells, Cell};
use crate::screenshot::engine::painter::{DrawOp, Figure, LineStyle, Segment, ROUND_LINE};

/// 虚线框、细线至少 1 物理像素宽。
const MIN_LINE_PX: f32 = 1.0;

/// 画到哪：`origin` 是画布左上角在本屏的位置（预览是 0,0，导出是选区左上角），`clip` 是选区（本屏坐标）。
/// `outline_scale` 有值时是预览：框选马赛克拖动中的草稿再描一圈白色虚线框（不进导出）。
pub(super) struct Canvas {
    pub(super) clip: Rect,
    pub(super) origin: Point,
    pub(super) outline_scale: Option<f32>,
}

impl Canvas {
    pub(super) fn point(&self, point: Point) -> (f32, f32) {
        (
            (point.x - self.origin.x) as f32,
            (point.y - self.origin.y) as f32,
        )
    }

    fn rect(&self, rect: Rect) -> RectF {
        RectF {
            x: (rect.x - self.origin.x) as f32,
            y: (rect.y - self.origin.y) as f32,
            width: rect.width as f32,
            height: rect.height as f32,
        }
    }
}

pub(super) fn annotations(
    ops: &mut Vec<DrawOp>,
    annotations: &Annotations,
    canvas: &Canvas,
    ctx: &SceneContext<'_>,
) {
    if !annotations.any() {
        return;
    }
    ops.push(DrawOp::PushClip {
        rect: canvas.rect(canvas.clip),
    });
    for annotation in annotations.visible() {
        draw(ops, annotation, canvas, ctx);
    }
    if let (Some(scale), Some(Annotation::MosaicBox { from, to })) =
        (canvas.outline_scale, annotations.draft())
    {
        let rect = normalize_rect(*from, *to);
        let dash = css_to_px(MOSAIC_BOX_DASH_CSS_PX, scale);
        ops.push(DrawOp::Path {
            figures: vec![box_figure(canvas.rect(rect))],
            width: css_to_px(MOSAIC_BOX_OUTLINE_CSS_PX, scale).max(MIN_LINE_PX),
            color: MOSAIC_BOX_OUTLINE,
            style: LineStyle {
                round: false,
                dash: Some((dash, dash)),
            },
        });
    }
    ops.push(DrawOp::PopClip);
}

fn draw(ops: &mut Vec<DrawOp>, annotation: &Annotation, canvas: &Canvas, ctx: &SceneContext<'_>) {
    match annotation {
        Annotation::Rect {
            from,
            to,
            ink,
            width,
        } => ops.push(DrawOp::Path {
            figures: vec![box_figure(canvas.rect(normalize_rect(*from, *to)))],
            width: *width as f32,
            color: ink.color(),
            style: ROUND_LINE,
        }),
        Annotation::Arrow {
            from,
            to,
            ink,
            width,
        } => ops.push(DrawOp::Path {
            figures: arrow_figures(canvas.point(*from), canvas.point(*to), *width as f32),
            width: *width as f32,
            color: ink.color(),
            style: ROUND_LINE,
        }),
        Annotation::Mosaic { points, brush } => {
            let mut cache = ctx.mosaic_cache.borrow_mut();
            let cells = stroke_cells(&ctx.pixels, points, *brush, MOSAIC_BLOCK_PX, &mut cache);
            fill_cells(ops, &cells, canvas);
        }
        Annotation::MosaicBox { from, to } => {
            let rect = normalize_rect(*from, *to);
            if is_empty_rect(rect) {
                return;
            }
            // 格子按整屏网格对齐，框边上的半格裁掉，不出框。
            ops.push(DrawOp::PushClip {
                rect: canvas.rect(rect),
            });
            let mut cache = ctx.mosaic_cache.borrow_mut();
            let cells = rect_cells(&ctx.pixels, rect, MOSAIC_BLOCK_PX, &mut cache);
            fill_cells(ops, &cells, canvas);
            ops.push(DrawOp::PopClip);
        }
        Annotation::Text {
            at,
            text,
            ink,
            font_px,
        } => super::text::annotation(ops, canvas, *at, text, ink.color(), *font_px, ctx.measure),
    }
}

fn fill_cells(ops: &mut Vec<DrawOp>, cells: &[Cell], canvas: &Canvas) {
    ops.extend(cells.iter().map(|cell| DrawOp::FillRect {
        rect: canvas.rect(cell.rect),
        color: cell.color,
    }));
}

/// 矩形的闭合描边路径（Canvas 的 `strokeRect`）。
pub(super) fn box_figure(rect: RectF) -> Figure {
    let (right, bottom) = (rect.x + rect.width, rect.y + rect.height);
    Figure {
        start: (rect.x, rect.y),
        segments: vec![
            Segment::Line {
                x: right,
                y: rect.y,
            },
            Segment::Line {
                x: right,
                y: bottom,
            },
            Segment::Line {
                x: rect.x,
                y: bottom,
            },
        ],
        closed: true,
    }
}

/// 箭头：杆 from→to，加两翼 wingA→to→wingB；翼长 = 线宽 × 倍数，和杆夹角固定。
fn arrow_figures(from: (f32, f32), to: (f32, f32), width: f32) -> Vec<Figure> {
    let angle = (to.1 - from.1).atan2(to.0 - from.0);
    let head = width * ARROW_HEAD_LENGTH_RATIO;
    let wing = |turn: f32| {
        (
            to.0 - head * (angle + turn).cos(),
            to.1 - head * (angle + turn).sin(),
        )
    };
    let (wing_a, wing_b) = (wing(-ARROW_HEAD_ANGLE_RAD), wing(ARROW_HEAD_ANGLE_RAD));
    let tip = Segment::Line { x: to.0, y: to.1 };
    vec![
        Figure {
            start: from,
            segments: vec![tip],
            closed: false,
        },
        Figure {
            start: wing_a,
            segments: vec![
                tip,
                Segment::Line {
                    x: wing_b.0,
                    y: wing_b.1,
                },
            ],
            closed: false,
        },
    ]
}
