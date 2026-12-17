//! 窗口吸附的命中（0.4.7 新增，对齐稿 4.2）：平台层在截屏同一时刻拍下的窗口外框（本屏坐标，按 Z 序
//! 最上面的在前，桌面本身已滤掉），找光标下最上层的那个，和本屏取交集；光标下没有窗口时取整块屏。

use super::geometry::{Point, Rect, Size};

/// 点在窗口里（右、下边不算：相邻窗口共边时归右下那个）。
fn covers(rect: Rect, point: Point) -> bool {
    point.x >= rect.x && point.x < rect.right() && point.y >= rect.y && point.y < rect.bottom()
}

fn intersect(a: Rect, b: Rect) -> Option<Rect> {
    let left = a.x.max(b.x);
    let top = a.y.max(b.y);
    let right = a.right().min(b.right());
    let bottom = a.bottom().min(b.bottom());
    (right > left && bottom > top).then_some(Rect {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
    })
}

/// 光标下要高亮、单击要选中的矩形。
pub(crate) fn snap_rect(windows: &[Rect], point: Point, bounds: Size) -> Rect {
    let screen = Rect {
        x: 0,
        y: 0,
        width: bounds.width,
        height: bounds.height,
    };
    windows
        .iter()
        .find(|rect| covers(**rect, point))
        .and_then(|rect| intersect(*rect, screen))
        .unwrap_or(screen)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOUNDS: Size = Size {
        width: 1920,
        height: 1080,
    };

    fn r(x: i32, y: i32, width: i32, height: i32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn the_topmost_window_under_the_cursor_wins() {
        let windows = [r(100, 100, 400, 300), r(0, 0, 1000, 800)];
        let at = |x, y| snap_rect(&windows, Point { x, y }, BOUNDS);
        assert_eq!(at(150, 150), r(100, 100, 400, 300));
        assert_eq!(at(700, 700), r(0, 0, 1000, 800));
    }

    #[test]
    fn windows_are_cut_to_the_screen() {
        let windows = [r(-50, 900, 400, 400)];
        assert_eq!(
            snap_rect(&windows, Point { x: 10, y: 1000 }, BOUNDS),
            r(0, 900, 350, 180)
        );
    }

    #[test]
    fn empty_space_selects_the_whole_screen() {
        assert_eq!(
            snap_rect(&[r(0, 0, 10, 10)], Point { x: 500, y: 500 }, BOUNDS),
            r(0, 0, 1920, 1080)
        );
    }
}
