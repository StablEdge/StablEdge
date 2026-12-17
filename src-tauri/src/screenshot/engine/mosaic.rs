//! 马赛克纯函数（移植 `mosaic.ts`）：画笔一笔盖到哪些格子、每格取冻结帧该格的平均色。
//!
//! 格子按整块屏的物理像素网格对齐（从屏左上角起每 [`super::constants::MOSAIC_BLOCK_PX`] 一格），
//! 不跟选区走：预览和导出算出来的格子完全相同，选区边上被截掉的半格由绘制时的裁剪处理。
//! 平均色永远取原始冻结帧，不受其他标注影响。冻结帧是 BGRA（Windows 截屏原样），和前端的 RGBA
//! 字节序不同，取色时按 BGRA 读。

use std::collections::HashMap;

use super::geometry::{Point, Rect, Size};
use super::painter::Color;

/// 每像素字节数与 BGRA 里各通道的位置。
const BYTES_PER_PIXEL: usize = 4;
const BLUE_AT: usize = 0;
const GREEN_AT: usize = 1;
const RED_AT: usize = 2;
/// 画笔采样步长：不超过半径和格宽里小的那个的一半，至少 1 像素。
const STEP_DIVISOR: f64 = 2.0;
const MIN_STEP: f64 = 1.0;

/// 整屏冻结帧（BGRA，行紧排）。
#[derive(Clone, Copy)]
pub(crate) struct PixelSource<'a> {
    pub(crate) bgra: &'a [u8],
    pub(crate) size: Size,
}

impl PixelSource<'_> {
    /// `(x, y)` 处的像素颜色；出帧返回 `None`。
    pub(crate) fn pixel(&self, x: i32, y: i32) -> Option<Color> {
        if x < 0 || y < 0 || x >= self.size.width || y >= self.size.height {
            return None;
        }
        let at = (y as usize * self.size.width as usize + x as usize) * BYTES_PER_PIXEL;
        let pixel = self.bgra.get(at..at + BYTES_PER_PIXEL)?;
        Some(Color::rgb(pixel[RED_AT], pixel[GREEN_AT], pixel[BLUE_AT]))
    }
}

/// 要画的一格：位置尺寸（屏边格子截短）与平均色。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Cell {
    pub(crate) rect: Rect,
    pub(crate) color: Color,
}

/// 格子平均色缓存：同一冻结帧、同一格子只算一次。键是 `row * 列数 + col`。
pub(crate) type ColorCache = HashMap<usize, Color>;

fn grid(bounds: Size, block: i32) -> (i32, i32) {
    if block <= 0 || bounds.width <= 0 || bounds.height <= 0 {
        return (0, 0);
    }
    // 向上取整；宽高已保证为正。
    (
        (bounds.width - 1) / block + 1,
        (bounds.height - 1) / block + 1,
    )
}

/// 第 (col, row) 格的平均色（四舍五入）；屏边不足一格时只算屏内部分。冻结帧不透明，不看 alpha。
pub(crate) fn block_average(source: &PixelSource<'_>, col: i32, row: i32, block: i32) -> Color {
    let (x0, y0) = (col * block, row * block);
    let x1 = (x0 + block).min(source.size.width);
    let y1 = (y0 + block).min(source.size.height);
    let (mut r, mut g, mut b, mut count) = (0u64, 0u64, 0u64, 0u64);
    for y in y0..y1 {
        for x in x0..x1 {
            if let Some(pixel) = source.pixel(x, y) {
                r += u64::from(pixel.r);
                g += u64::from(pixel.g);
                b += u64::from(pixel.b);
                count += 1;
            }
        }
    }
    if count == 0 {
        return Color::rgb(0, 0, 0);
    }
    // 整数四舍五入，和前端 Math.round（正数时 .5 进位）一致。
    let mean = |sum: u64| u8::try_from((sum + count / 2) / count).unwrap_or(u8::MAX);
    Color::rgb(mean(r), mean(g), mean(b))
}

/// 把一笔的折线按步长插值成采样点（含首尾）。
pub(crate) fn sample_stroke(points: &[Point], step: f64) -> Vec<(f64, f64)> {
    let Some(first) = points.first() else {
        return Vec::new();
    };
    let mut samples = vec![(f64::from(first.x), f64::from(first.y))];
    for pair in points.windows(2) {
        let (ax, ay) = (f64::from(pair[0].x), f64::from(pair[0].y));
        let (bx, by) = (f64::from(pair[1].x), f64::from(pair[1].y));
        let length = (bx - ax).hypot(by - ay);
        let segments = (length / step).ceil().max(1.0) as u32;
        for s in 1..=segments {
            let t = f64::from(s) / f64::from(segments);
            samples.push((ax + (bx - ax) * t, ay + (by - ay) * t));
        }
    }
    samples
}

/// 圆和格子有没有交：格子上离圆心最近的点在圆内（含圆周）。
fn circle_touches_block(center: (f64, f64), radius: f64, x0: f64, y0: f64, block: f64) -> bool {
    let nearest_x = center.0.clamp(x0, x0 + block);
    let nearest_y = center.1.clamp(y0, y0 + block);
    let (dx, dy) = (nearest_x - center.0, nearest_y - center.1);
    dx * dx + dy * dy <= radius * radius
}

/// 圆形画笔沿折线走一遍盖到的格子键，按首次盖到的顺序；出屏的部分不算。
pub(crate) fn stroke_block_keys(
    points: &[Point],
    brush: i32,
    block: i32,
    bounds: Size,
) -> Vec<usize> {
    let radius = f64::from(brush) / 2.0;
    let (cols, rows) = grid(bounds, block);
    if cols == 0 || rows == 0 || radius <= 0.0 {
        return Vec::new();
    }
    let block_f = f64::from(block);
    let step = (radius.min(block_f) / STEP_DIVISOR).max(MIN_STEP);
    let cell = |value: f64| (value / block_f).floor() as i64;
    let mut seen = std::collections::HashSet::new();
    let mut keys = Vec::new();
    for center in sample_stroke(points, step) {
        let col_start = cell(center.0 - radius).max(0);
        let col_end = cell(center.0 + radius).min(i64::from(cols) - 1);
        let row_start = cell(center.1 - radius).max(0);
        let row_end = cell(center.1 + radius).min(i64::from(rows) - 1);
        for row in row_start..=row_end {
            for col in col_start..=col_end {
                let key = (row * i64::from(cols) + col) as usize;
                if seen.contains(&key) {
                    continue;
                }
                let (x0, y0) = (col as f64 * block_f, row as f64 * block_f);
                if circle_touches_block(center, radius, x0, y0, block_f) {
                    seen.insert(key);
                    keys.push(key);
                }
            }
        }
    }
    keys
}

/// 矩形盖到的格子键，按行先序；正好压在格线上的右边、下边不多吃一格；只算屏内部分。
pub(crate) fn rect_block_keys(rect: Rect, block: i32, bounds: Size) -> Vec<usize> {
    let (cols, rows) = grid(bounds, block);
    if cols == 0 || rows == 0 || rect.width <= 0 || rect.height <= 0 {
        return Vec::new();
    }
    let col_start = rect.x.div_euclid(block).max(0);
    let col_end = ((rect.right() + block - 1).div_euclid(block) - 1).min(cols - 1);
    let row_start = rect.y.div_euclid(block).max(0);
    let row_end = ((rect.bottom() + block - 1).div_euclid(block) - 1).min(rows - 1);
    let mut keys = Vec::new();
    for row in row_start..=row_end {
        for col in col_start..=col_end {
            keys.push((row * cols + col) as usize);
        }
    }
    keys
}

/// 一笔涂抹马赛克要画的格子。`cache` 跨笔、跨帧重绘复用。
pub(crate) fn stroke_cells(
    source: &PixelSource<'_>,
    points: &[Point],
    brush: i32,
    block: i32,
    cache: &mut ColorCache,
) -> Vec<Cell> {
    let keys = stroke_block_keys(points, brush, block, source.size);
    cells_for_keys(source, &keys, block, cache)
}

/// 框选马赛克要画的格子；画的时候再裁剪到矩形，框边上的半格不出框。
pub(crate) fn rect_cells(
    source: &PixelSource<'_>,
    rect: Rect,
    block: i32,
    cache: &mut ColorCache,
) -> Vec<Cell> {
    let keys = rect_block_keys(rect, block, source.size);
    cells_for_keys(source, &keys, block, cache)
}

fn cells_for_keys(
    source: &PixelSource<'_>,
    keys: &[usize],
    block: i32,
    cache: &mut ColorCache,
) -> Vec<Cell> {
    let (cols, _) = grid(source.size, block);
    let Ok(cols) = usize::try_from(cols) else {
        return Vec::new();
    };
    if cols == 0 {
        return Vec::new();
    }
    keys.iter()
        .map(|&key| {
            let (col, row) = ((key % cols) as i32, (key / cols) as i32);
            let color = *cache
                .entry(key)
                .or_insert_with(|| block_average(source, col, row, block));
            let (x, y) = (col * block, row * block);
            Cell {
                rect: Rect {
                    x,
                    y,
                    width: block.min(source.size.width - x),
                    height: block.min(source.size.height - y),
                },
                color,
            }
        })
        .collect()
}

#[cfg(test)]
#[path = "mosaic_tests.rs"]
mod tests;
