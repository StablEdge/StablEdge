//! 框选状态机：移植 `useSelection` 的手势规则与 `OverlayStage` 的键鼠规则（对齐稿 3.4）。

use super::*;
use crate::screenshot::engine::input::Key;

const SIZE: Size = Size {
    width: 1920,
    height: 1080,
};
/// 150% 缩放：点击容差 4.5 物理像素，手柄命中 10.5。
const SCALE: f32 = 1.5;

pub(super) fn infos(screens: usize) -> Vec<ScreenInfo> {
    vec![
        ScreenInfo {
            size: SIZE,
            scale: SCALE
        };
        screens
    ]
}

/// 不吸附的舞台（和 W① 的行为一致）。
pub(super) fn stage(screens: usize) -> Stage {
    Stage::new(infos(screens), Brush::default(), Vec::new())
}

pub(super) fn p(x: i32, y: i32) -> Point {
    Point { x, y }
}

pub(super) fn down(point: Point) -> Input {
    Input::PointerDown {
        point,
        button: Button::Left,
    }
}

pub(super) fn up(point: Point) -> Input {
    Input::PointerUp {
        point,
        button: Button::Left,
    }
}

pub(super) fn right_click() -> Input {
    Input::PointerUp {
        point: p(0, 0),
        button: Button::Right,
    }
}

/// 在 `screen` 上从 `from` 拖到 `to` 松开。
pub(super) fn drag(stage: &mut Stage, screen: usize, from: Point, to: Point) {
    stage.handle(screen, down(from));
    stage.handle(screen, Input::PointerMove { point: to });
    stage.handle(screen, up(to));
}

pub(super) const SELECTED: Rect = Rect {
    x: 100,
    y: 100,
    width: 200,
    height: 100,
};

pub(super) fn selected(screens: usize) -> Stage {
    let mut stage = stage(screens);
    drag(&mut stage, 0, p(100, 100), p(300, 200));
    assert_eq!(stage.selection_on(0), Some(SELECTED));
    stage
}

#[test]
fn dragging_creates_a_selection_and_claims_the_screen() {
    let mut stage = stage(2);
    let effects = stage.handle(0, down(p(300, 200)));
    assert_eq!(effects, vec![Effect::CaptureMouse, Effect::RedrawAll]);
    assert!(stage.inactive(1));
    stage.handle(0, Input::PointerMove { point: p(100, 100) });
    assert!(!stage.idle());
    assert!(!stage.handles_shown());
    assert!(stage.toolbar_on(0).is_none());
    stage.handle(0, up(p(100, 100)));
    assert_eq!(stage.selection_on(0), Some(SELECTED));
    assert_eq!(stage.selection_on(1), None);
}

#[test]
fn a_click_within_the_slop_leaves_nothing_and_releases_the_claim() {
    let mut stage = stage(2);
    drag(&mut stage, 0, p(100, 100), p(104, 96));
    assert_eq!(stage.selection_on(0), None);
    assert!(!stage.inactive(1));
}

#[test]
fn moving_past_the_slop_once_keeps_tracking_small_moves() {
    let mut stage = stage(1);
    stage.handle(0, down(p(100, 100)));
    stage.handle(0, Input::PointerMove { point: p(110, 110) });
    stage.handle(0, Input::PointerMove { point: p(102, 103) });
    stage.handle(0, up(p(102, 103)));
    assert_eq!(
        stage.selection_on(0),
        Some(Rect {
            x: 100,
            y: 100,
            width: 2,
            height: 3
        })
    );
}

#[test]
fn inactive_screens_ignore_the_left_button_and_show_an_arrow() {
    let mut stage = selected(2);
    assert!(stage.handle(1, down(p(10, 10))).is_empty());
    let hover = stage.handle(1, Input::PointerMove { point: p(10, 10) });
    assert_eq!(hover, vec![Effect::SetCursor(CursorKind::Arrow)]);
}

#[test]
fn dragging_inside_moves_and_handles_resize() {
    let mut stage = selected(1);
    drag(&mut stage, 0, p(150, 150), p(200, 130));
    assert_eq!(
        stage.selection_on(0),
        Some(Rect {
            x: 150,
            y: 80,
            ..SELECTED
        })
    );
    drag(&mut stage, 0, p(350, 180), p(450, 280));
    assert_eq!(
        stage.selection_on(0),
        Some(Rect {
            x: 150,
            y: 80,
            width: 300,
            height: 200
        })
    );
}

#[test]
fn resizing_to_a_line_drops_the_selection() {
    let mut stage = selected(1);
    drag(&mut stage, 0, p(300, 200), p(100, 300));
    assert_eq!(stage.selection_on(0), None);
}

#[test]
fn pointer_positions_are_clamped_to_the_screen() {
    let mut stage = stage(1);
    drag(&mut stage, 0, p(1800, 1000), p(5000, -40));
    assert_eq!(
        stage.selection_on(0),
        Some(Rect {
            x: 1800,
            y: 0,
            width: 120,
            height: 1000
        })
    );
}

#[test]
fn right_click_clears_the_selection_then_cancels() {
    let mut stage = selected(2);
    assert_eq!(
        stage.handle(0, right_click()),
        vec![Effect::ReleaseMouse, Effect::RedrawAll]
    );
    assert_eq!(stage.selection_on(0), None);
    assert!(!stage.inactive(1));
    assert_eq!(stage.handle(0, right_click()), vec![Effect::Cancel]);
}

#[test]
fn right_click_on_an_inactive_screen_cancels() {
    let mut stage = selected(2);
    assert_eq!(stage.handle(1, right_click()), vec![Effect::Cancel]);
}

#[test]
fn enter_commits_once_and_busy_ignores_right_click() {
    let mut stage = selected(1);
    let effects = stage.handle(0, Input::Key(Key::Enter));
    assert_eq!(
        effects,
        vec![
            Effect::Commit {
                screen: 0,
                rect: SELECTED
            },
            Effect::RedrawAll
        ]
    );
    assert!(stage.handle(0, Input::Key(Key::Enter)).is_empty());
    assert!(stage.handle(0, right_click()).is_empty());
    assert!(stage.handle(0, down(p(500, 500))).is_empty());
}

#[test]
fn a_rejected_commit_shows_the_hint_and_allows_retrying() {
    let mut stage = selected(1);
    stage.handle(0, Input::Key(Key::Enter));
    assert_eq!(stage.commit_failed(), vec![Effect::RedrawAll]);
    assert!(stage.commit_failed_shown());
    assert_eq!(stage.handle(0, Input::Key(Key::Enter)).len(), 2);
    assert!(!stage.commit_failed_shown());
}

#[test]
fn enter_without_a_selection_does_nothing() {
    let mut stage = stage(1);
    assert!(stage.handle(0, Input::Key(Key::Enter)).is_empty());
}

#[test]
fn double_click_inside_commits_and_outside_starts_a_new_selection() {
    let mut stage = selected(1);
    let outside = stage.handle(0, Input::DoubleClick { point: p(600, 600) });
    assert_eq!(outside, vec![Effect::CaptureMouse, Effect::Redraw(0)]);
    stage.handle(0, up(p(600, 600)));
    assert_eq!(stage.selection_on(0), None);

    let mut stage = selected(1);
    let inside = stage.handle(0, Input::DoubleClick { point: p(150, 150) });
    assert_eq!(
        inside.first(),
        Some(&Effect::Commit {
            screen: 0,
            rect: SELECTED
        })
    );
}

#[test]
fn escape_and_close_cancel_even_while_busy() {
    let mut stage = selected(1);
    stage.handle(0, Input::Key(Key::Enter));
    assert_eq!(
        stage.handle(0, Input::Key(Key::Escape)),
        vec![Effect::Cancel]
    );
    assert_eq!(stage.handle(0, Input::Close), vec![Effect::Cancel]);
}

#[test]
fn hovering_reports_the_matching_cursor() {
    let mut stage = selected(1);
    let at = |stage: &mut Stage, point| stage.handle(0, Input::PointerMove { point });
    assert_eq!(
        at(&mut stage, p(150, 150)),
        vec![Effect::SetCursor(CursorKind::Move)]
    );
    assert_eq!(
        at(&mut stage, p(300, 150)),
        vec![Effect::SetCursor(CursorKind::SizeWe)]
    );
    assert_eq!(
        at(&mut stage, p(900, 900)),
        vec![Effect::SetCursor(CursorKind::Cross)]
    );
}

#[test]
fn unknown_screens_are_ignored() {
    let mut stage = stage(1);
    assert!(stage.handle(3, Input::Key(Key::Escape)).is_empty());
}
