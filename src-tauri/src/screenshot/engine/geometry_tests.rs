//! 移植 `geometry.test.ts`。`toPhysicalPoint` / `rectToCss` 两条不移：原生窗口收到的就是物理像素，
//! 不再有 CSS ↔ 物理像素的指针换算；夹边部分由 `clamp_point` 用例覆盖。

use super::*;
use crate::screenshot::engine::constants::TOOLBAR_GAP_CSS_PX as GAP;

const SCREEN: Size = Size {
    width: 1920,
    height: 1080,
};
const RECT: Rect = Rect {
    x: 100,
    y: 100,
    width: 200,
    height: 100,
};

fn p(x: i32, y: i32) -> Point {
    Point { x, y }
}

fn r(x: i32, y: i32, width: i32, height: i32) -> Rect {
    Rect {
        x,
        y,
        width,
        height,
    }
}

fn rf(x: f32, y: f32, width: f32, height: f32) -> RectF {
    RectF {
        x,
        y,
        width,
        height,
    }
}

#[test]
fn clamp_point_keeps_points_on_screen() {
    assert_eq!(clamp_point(p(2500, -1), SCREEN), p(1920, 0));
    assert_eq!(clamp_point(p(-5, 2000), SCREEN), p(0, 1080));
}

#[test]
fn normalize_rect_gives_top_left_and_non_negative_size() {
    assert_eq!(
        normalize_rect(p(300, 50), p(100, 150)),
        r(100, 50, 200, 100)
    );
}

#[test]
fn point_on_the_edge_is_inside() {
    assert!(point_in_rect(RECT, p(300, 200)));
    assert!(!point_in_rect(RECT, p(301, 150)));
}

#[test]
fn hits_all_eight_handles_within_tolerance() {
    assert_eq!(hit_handle(RECT, p(102, 98), 6.0), Some(Handle::Nw));
    assert_eq!(hit_handle(RECT, p(200, 100), 6.0), Some(Handle::N));
    assert_eq!(hit_handle(RECT, p(300, 100), 6.0), Some(Handle::Ne));
    assert_eq!(hit_handle(RECT, p(300, 150), 6.0), Some(Handle::E));
    assert_eq!(hit_handle(RECT, p(300, 200), 6.0), Some(Handle::Se));
    assert_eq!(hit_handle(RECT, p(200, 200), 6.0), Some(Handle::S));
    assert_eq!(hit_handle(RECT, p(100, 200), 6.0), Some(Handle::Sw));
    assert_eq!(hit_handle(RECT, p(100, 150), 6.0), Some(Handle::W));
    assert_eq!(hit_handle(RECT, p(150, 150), 6.0), None);
    assert_eq!(hit_handle(RECT, p(108, 100), 6.0), None);
}

#[test]
fn corner_handles_win_on_tiny_selections() {
    assert_eq!(hit_handle(r(0, 0, 4, 4), p(1, 1), 6.0), Some(Handle::Nw));
}

#[test]
fn resize_moves_only_the_dragged_edges() {
    assert_eq!(
        resize_rect(RECT, Handle::Se, p(400, 260), SCREEN),
        r(100, 100, 300, 160)
    );
    assert_eq!(
        resize_rect(RECT, Handle::N, p(999, 40), SCREEN),
        r(100, 40, 200, 160)
    );
}

#[test]
fn resize_flips_past_the_opposite_edge_and_stays_on_screen() {
    assert_eq!(
        resize_rect(RECT, Handle::W, p(350, 0), SCREEN),
        r(300, 100, 50, 100)
    );
    assert_eq!(
        resize_rect(RECT, Handle::Se, p(5000, 5000), SCREEN),
        r(100, 100, 1820, 980)
    );
}

#[test]
fn move_stays_on_screen() {
    assert_eq!(move_rect(RECT, 50, -20, SCREEN), r(150, 80, 200, 100));
    assert_eq!(move_rect(RECT, -500, 5000, SCREEN), r(0, 980, 200, 100));
}

const PANEL: SizeF = SizeF {
    width: 300.0,
    height: 80.0,
};
const VIEWPORT: SizeF = SizeF {
    width: 1280.0,
    height: 720.0,
};

#[test]
fn toolbar_sits_below_right_aligned_by_default() {
    let placed = place_toolbar(rf(100.0, 100.0, 400.0, 200.0), PANEL, VIEWPORT, GAP);
    assert_eq!(placed, (200.0, 308.0, ToolbarPlacement::Below));
}

#[test]
fn toolbar_flips_above_when_below_does_not_fit() {
    let placed = place_toolbar(rf(100.0, 300.0, 400.0, 380.0), PANEL, VIEWPORT, GAP);
    assert_eq!(placed, (200.0, 212.0, ToolbarPlacement::Above));
}

#[test]
fn toolbar_goes_inside_when_neither_side_fits() {
    let placed = place_toolbar(rf(0.0, 0.0, 1280.0, 720.0), PANEL, VIEWPORT, GAP);
    assert_eq!(placed, (972.0, 632.0, ToolbarPlacement::Inside));
}

#[test]
fn toolbar_never_leaves_the_left_edge() {
    let placed = place_toolbar(rf(0.0, 100.0, 100.0, 100.0), PANEL, VIEWPORT, GAP);
    assert_eq!(placed.0, 0.0);
}

#[test]
fn size_label_goes_above_or_inside_when_no_room() {
    let label = SizeF {
        width: 80.0,
        height: 18.0,
    };
    assert_eq!(
        place_size_label(rf(60.0, 70.0, 10.0, 10.0), label, 4.0),
        (60.0, 48.0)
    );
    assert_eq!(
        place_size_label(rf(60.0, 10.0, 10.0, 10.0), label, 4.0),
        (60.0, 14.0)
    );
}
