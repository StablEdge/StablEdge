//! 工具条图标：照 0.4.6 前端用的图标（lucide 的 Square / ArrowUpRight / Type / Undo2 / X / Check，
//! 以及我们自绘的 MosaicBrush / MosaicBox）在 24 格网格上的路径，换成绘制指令。
//!
//! lucide 的路径数据按 ISC 许可使用，许可要求保留下面的版权与许可声明：
//!
//! ISC License
//!
//! Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT).
//! All other copyright (c) for Lucide are held by Lucide Contributors 2022.
//!
//! Permission to use, copy, modify, and/or distribute this software for any purpose with or without
//! fee is hereby granted, provided that the above copyright notice and this permission notice appear
//! in all copies.
//!
//! THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
//! SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE
//! AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
//! WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
//! NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE
//! OF THIS SOFTWARE.

use super::geometry::RectF;
use super::layout_constants::{ICON_GRID, ICON_STROKE_GRID};
use super::painter::{Color, DrawOp, Figure, LineStyle, Segment, ROUND_LINE};
use super::tools::Tool;

/// 自绘马赛克图标里 4 块小方块由浅到深的不透明度、边长与圆角（网格单位）。
const SHADES: [f32; 4] = [0.3, 0.55, 0.8, 1.0];
const BLOCK_GRID: f32 = 6.0;
const BLOCK_RADIUS_GRID: f32 = 1.0;
/// 涂抹马赛克：4 块从左下到右上斜排。
const BRUSH_BLOCKS: [(f32, f32); 4] = [(1.5, 16.5), (6.5, 11.5), (11.5, 6.5), (16.5, 1.5)];
/// 框选马赛克：田字 4 块，外面一圈虚线圆角框（`strokeDasharray="3 2.6"`）。
const BOX_BLOCKS: [(f32, f32); 4] = [(6.0, 6.0), (12.0, 6.0), (6.0, 12.0), (12.0, 12.0)];
const BOX_FRAME: (f32, f32, f32, f32, f32) = (2.5, 2.5, 19.0, 19.0, 2.0);
const BOX_DASH: (f32, f32) = (3.0, 2.6);
/// Square：`rect x=3 y=3 width=18 height=18 rx=2`。
const SQUARE: (f32, f32, f32, f32, f32) = (3.0, 3.0, 18.0, 18.0, 2.0);
/// Undo2 那段圆弧的半径。
const UNDO_ARC_RADIUS: f32 = 5.5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Icon {
    Tool(Tool),
    Undo,
    Cancel,
    Done,
}

/// 网格坐标 → 屏上坐标。
struct Grid {
    x: f32,
    y: f32,
    unit: f32,
}

impl Grid {
    fn at(&self, gx: f32, gy: f32) -> (f32, f32) {
        (self.x + gx * self.unit, self.y + gy * self.unit)
    }

    fn polyline(&self, points: &[(f32, f32)]) -> Figure {
        let start = points
            .first()
            .map_or((self.x, self.y), |&(x, y)| self.at(x, y));
        let segments = points
            .iter()
            .skip(1)
            .map(|&(gx, gy)| {
                let (x, y) = self.at(gx, gy);
                Segment::Line { x, y }
            })
            .collect();
        Figure {
            start,
            segments,
            closed: false,
        }
    }

    fn arc(&self, gx: f32, gy: f32, radius: f32) -> Segment {
        let (x, y) = self.at(gx, gy);
        Segment::Arc {
            x,
            y,
            radius: radius * self.unit,
            clockwise: true,
        }
    }

    fn rounded_rect(&self, (x, y, w, h, r): (f32, f32, f32, f32, f32)) -> Figure {
        let line = |gx, gy| {
            let (x, y) = self.at(gx, gy);
            Segment::Line { x, y }
        };
        Figure {
            start: self.at(x + r, y),
            segments: vec![
                line(x + w - r, y),
                self.arc(x + w, y + r, r),
                line(x + w, y + h - r),
                self.arc(x + w - r, y + h, r),
                line(x + r, y + h),
                self.arc(x, y + h - r, r),
                line(x, y + r),
                self.arc(x + r, y, r),
            ],
            closed: true,
        }
    }

    fn blocks(&self, ops: &mut Vec<DrawOp>, at: [(f32, f32); 4], color: Color) {
        for (&(gx, gy), shade) in at.iter().zip(SHADES) {
            let (x, y) = self.at(gx, gy);
            ops.push(DrawOp::RoundedRect {
                rect: RectF {
                    x,
                    y,
                    width: BLOCK_GRID * self.unit,
                    height: BLOCK_GRID * self.unit,
                },
                radius: BLOCK_RADIUS_GRID * self.unit,
                fill: color.faded(shade),
                stroke: None,
            });
        }
    }
}

/// 把图标画进 `bounds`（正方形，图标位的尺寸）。
pub(crate) fn icon_ops(icon: Icon, bounds: RectF, color: Color) -> Vec<DrawOp> {
    let grid = Grid {
        x: bounds.x,
        y: bounds.y,
        unit: bounds.width / ICON_GRID,
    };
    let width = ICON_STROKE_GRID * grid.unit;
    let stroke = |figures: Vec<Figure>, style: LineStyle| DrawOp::Path {
        figures,
        width,
        color,
        style,
    };
    let mut ops = Vec::new();
    match icon {
        Icon::Tool(Tool::Rect) => ops.push(stroke(vec![grid.rounded_rect(SQUARE)], ROUND_LINE)),
        Icon::Tool(Tool::Arrow) => ops.push(stroke(
            vec![
                grid.polyline(&[(7.0, 7.0), (17.0, 7.0), (17.0, 17.0)]),
                grid.polyline(&[(7.0, 17.0), (17.0, 7.0)]),
            ],
            ROUND_LINE,
        )),
        Icon::Tool(Tool::Text) => ops.push(stroke(
            vec![
                grid.polyline(&[(4.0, 7.0), (4.0, 4.0), (20.0, 4.0), (20.0, 7.0)]),
                grid.polyline(&[(9.0, 20.0), (15.0, 20.0)]),
                grid.polyline(&[(12.0, 4.0), (12.0, 20.0)]),
            ],
            ROUND_LINE,
        )),
        Icon::Tool(Tool::Mosaic) => grid.blocks(&mut ops, BRUSH_BLOCKS, color),
        Icon::Tool(Tool::MosaicBox) => {
            let dash = Some((BOX_DASH.0 * grid.unit, BOX_DASH.1 * grid.unit));
            let style = LineStyle { round: true, dash };
            ops.push(stroke(vec![grid.rounded_rect(BOX_FRAME)], style));
            grid.blocks(&mut ops, BOX_BLOCKS, color);
        }
        Icon::Undo => {
            let mut sweep = grid.polyline(&[(4.0, 9.0), (14.5, 9.0)]);
            sweep.segments.extend([
                grid.arc(20.0, 14.5, UNDO_ARC_RADIUS),
                grid.arc(14.5, 20.0, UNDO_ARC_RADIUS),
            ]);
            let (x, y) = grid.at(11.0, 20.0);
            sweep.segments.push(Segment::Line { x, y });
            let head = grid.polyline(&[(9.0, 14.0), (4.0, 9.0), (9.0, 4.0)]);
            ops.push(stroke(vec![head, sweep], ROUND_LINE));
        }
        Icon::Cancel => ops.push(stroke(
            vec![
                grid.polyline(&[(18.0, 6.0), (6.0, 18.0)]),
                grid.polyline(&[(6.0, 6.0), (18.0, 18.0)]),
            ],
            ROUND_LINE,
        )),
        Icon::Done => ops.push(stroke(
            vec![grid.polyline(&[(20.0, 6.0), (9.0, 17.0), (4.0, 12.0)])],
            ROUND_LINE,
        )),
    }
    ops
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOUNDS: RectF = RectF {
        x: 100.0,
        y: 50.0,
        width: 48.0,
        height: 48.0,
    };

    #[test]
    fn paths_scale_from_the_24_unit_grid() {
        let ops = icon_ops(Icon::Done, BOUNDS, Color::rgb(0, 0, 0));
        let DrawOp::Path { figures, width, .. } = &ops[0] else {
            panic!("check mark is a path");
        };
        assert_eq!(*width, 4.0);
        assert_eq!(figures[0].start, (140.0, 62.0));
        assert_eq!(figures[0].segments[0], Segment::Line { x: 118.0, y: 84.0 });
    }

    #[test]
    fn mosaic_icons_fade_their_blocks_in_order() {
        let ops = icon_ops(Icon::Tool(Tool::Mosaic), BOUNDS, Color::rgb(10, 20, 30));
        let alphas: Vec<f32> = ops
            .iter()
            .filter_map(|op| match op {
                DrawOp::RoundedRect { fill, .. } => Some(fill.a),
                _ => None,
            })
            .collect();
        assert_eq!(alphas, SHADES.to_vec());
    }

    #[test]
    fn the_mosaic_box_frame_is_dashed_and_closed() {
        let ops = icon_ops(Icon::Tool(Tool::MosaicBox), BOUNDS, Color::rgb(0, 0, 0));
        let DrawOp::Path { figures, style, .. } = &ops[0] else {
            panic!("frame is a path");
        };
        assert!(figures[0].closed);
        assert_eq!(style.dash, Some((6.0, 5.2)));
    }
}
