//! 放大镜（0.4.7 新增，对齐稿 4.1）：以光标为中心取 15×15 物理像素，最近邻放大到 120×120 CSS 像素，
//! 下方信息条写坐标、中心像素颜色和「按 C 复制」。默认放在光标右下方，碰到屏边翻到另一侧。

use super::constants::css_to_px;
use super::geometry::{Point, Rect, RectF, Size, SizeF};
use super::layout_constants::{
    MAGNIFIER_BAR_GAP_CSS_PX, MAGNIFIER_LENS_CSS_PX, MAGNIFIER_OFFSET_CSS_PX, MAGNIFIER_SAMPLE_PX,
};
use super::painter::Color;

/// 摆好的放大镜（本屏物理像素）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct LensLayout {
    /// 取样框（冻结帧坐标，可能伸出屏外）。
    pub(crate) sample: Rect,
    pub(crate) lens: RectF,
    /// 每个取样像素放大后的边长。
    pub(crate) zoom: f32,
    pub(crate) bar: RectF,
}

/// `#RRGGBB`（大写，和取色器的常见写法一致）。
pub(crate) fn hex(color: Color) -> String {
    format!("#{:02X}{:02X}{:02X}", color.r, color.g, color.b)
}

/// 信息条第一行：光标的物理坐标。
pub(crate) fn coordinates(point: Point) -> String {
    format!("{}, {}", point.x, point.y)
}

/// 按光标位置和信息条内容尺寸（`bar`）摆放大镜。
pub(crate) fn layout(cursor: Point, bar: SizeF, scale: f32, viewport: Size) -> LensLayout {
    let lens_size = css_to_px(MAGNIFIER_LENS_CSS_PX, scale);
    let gap = css_to_px(MAGNIFIER_BAR_GAP_CSS_PX, scale);
    let offset = css_to_px(MAGNIFIER_OFFSET_CSS_PX, scale);
    let width = lens_size.max(bar.width);
    let height = lens_size + gap + bar.height;
    let place = |at: i32, size: f32, limit: i32| {
        let after = at as f32 + offset;
        let start = if after + size > limit as f32 {
            at as f32 - offset - size
        } else {
            after
        };
        start.max(0.0).round()
    };
    let x = place(cursor.x, width, viewport.width);
    let y = place(cursor.y, height, viewport.height);
    let half = MAGNIFIER_SAMPLE_PX / 2;
    LensLayout {
        sample: Rect {
            x: cursor.x - half,
            y: cursor.y - half,
            width: MAGNIFIER_SAMPLE_PX,
            height: MAGNIFIER_SAMPLE_PX,
        },
        lens: RectF {
            x: x + ((width - lens_size) / 2.0).round(),
            y,
            width: lens_size,
            height: lens_size,
        },
        zoom: lens_size / MAGNIFIER_SAMPLE_PX as f32,
        bar: RectF {
            x,
            y: y + lens_size + gap,
            width,
            height: bar.height,
        },
    }
}

impl LensLayout {
    /// 取样框落在屏内的部分，以及它在放大镜里对应的位置；整块都在屏外时返回 `None`
    /// （渲染目标不许源矩形出界，所以先在这里裁好）。
    pub(crate) fn visible(&self, viewport: Size) -> Option<(Rect, RectF)> {
        let left = self.sample.x.max(0);
        let top = self.sample.y.max(0);
        let right = self.sample.right().min(viewport.width);
        let bottom = self.sample.bottom().min(viewport.height);
        if right <= left || bottom <= top {
            return None;
        }
        let src = Rect {
            x: left,
            y: top,
            width: right - left,
            height: bottom - top,
        };
        let dst = RectF {
            x: self.lens.x + (left - self.sample.x) as f32 * self.zoom,
            y: self.lens.y + (top - self.sample.y) as f32 * self.zoom,
            width: src.width as f32 * self.zoom,
            height: src.height as f32 * self.zoom,
        };
        Some((src, dst))
    }

    /// 中心像素在放大镜里的格子。
    pub(crate) fn center_cell(&self) -> RectF {
        let index = (MAGNIFIER_SAMPLE_PX / 2) as f32;
        RectF {
            x: self.lens.x + index * self.zoom,
            y: self.lens.y + index * self.zoom,
            width: self.zoom,
            height: self.zoom,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VIEWPORT: Size = Size {
        width: 1920,
        height: 1080,
    };
    const BAR: SizeF = SizeF {
        width: 100.0,
        height: 52.0,
    };

    #[test]
    fn hex_is_upper_case_rrggbb() {
        assert_eq!(hex(Color::rgb(0x0a, 0xbc, 0xff)), "#0ABCFF");
        assert_eq!(coordinates(Point { x: 12, y: -3 }), "12, -3");
    }

    #[test]
    fn sits_down_right_of_the_cursor_with_an_eightfold_zoom() {
        let lens = layout(Point { x: 100, y: 100 }, BAR, 1.0, VIEWPORT);
        assert_eq!(
            (lens.lens.x, lens.lens.y, lens.lens.width),
            (120.0, 120.0, 120.0)
        );
        assert_eq!(lens.zoom, 8.0);
        assert_eq!(lens.bar.y, 120.0 + 120.0 + 4.0);
        assert_eq!(
            lens.sample,
            Rect {
                x: 93,
                y: 93,
                width: 15,
                height: 15
            }
        );
        assert_eq!(lens.center_cell().x, 120.0 + 7.0 * 8.0);
    }

    #[test]
    fn flips_at_the_screen_edges() {
        let lens = layout(Point { x: 1900, y: 1070 }, BAR, 1.0, VIEWPORT);
        assert_eq!(lens.lens.x, 1900.0 - 20.0 - 120.0);
        assert_eq!(lens.lens.y, 1070.0 - 20.0 - (120.0 + 4.0 + 52.0));
    }

    #[test]
    fn a_wide_bar_centres_the_lens_over_it() {
        let wide = SizeF {
            width: 160.0,
            ..BAR
        };
        let lens = layout(Point { x: 100, y: 100 }, wide, 1.0, VIEWPORT);
        assert_eq!(lens.bar.width, 160.0);
        assert_eq!(lens.lens.x, 120.0 + 20.0);
    }

    #[test]
    fn the_part_outside_the_screen_is_cut_from_source_and_lens() {
        let lens = layout(Point { x: 3, y: 500 }, BAR, 1.0, VIEWPORT);
        let (src, dst) = lens.visible(VIEWPORT).expect("partly on screen");
        assert_eq!(
            src,
            Rect {
                x: 0,
                y: 493,
                width: 11,
                height: 15
            }
        );
        assert_eq!(dst.x, lens.lens.x + 4.0 * 8.0);
        assert_eq!(dst.width, 11.0 * 8.0);
    }
}
