//! W② 的状态机用例：工具条按钮、画标注与撤销、窗口吸附、放大镜与取色、丢捕获、悬停提示
//! （移植 `OverlayStage.test.tsx` / `OverlayToolbar.test.tsx` 里对应的交互，新增的按对齐稿 4.1 / 4.2）。

use super::tests::{down, drag, infos, p, right_click, selected, stage, up, SELECTED};
use super::*;
use crate::screenshot::engine::input::Key;
use crate::screenshot::engine::layout_constants::TOOLTIP_DELAY_MS;

/// 在工具条按钮中心点一下（按下 + 原地松开）。
pub(super) fn click(stage: &mut Stage, button: ToolbarButton) -> Vec<Effect> {
    let at = button_center(stage, button);
    stage.handle(0, down(at));
    stage.handle(0, up(at))
}

fn button_center(stage: &Stage, button: ToolbarButton) -> Point {
    let layout = stage.toolbar_on(0).expect("toolbar shown");
    let rect = layout
        .buttons
        .iter()
        .find(|(candidate, _)| *candidate == button)
        .map(|(_, rect)| *rect)
        .expect("button laid out");
    p(
        (rect.x + rect.width / 2.0) as i32,
        (rect.y + rect.height / 2.0) as i32,
    )
}

fn move_to(stage: &mut Stage, screen: usize, point: Point) -> Vec<Effect> {
    stage.handle(screen, Input::PointerMove { point })
}

const WINDOW: Rect = Rect {
    x: 400,
    y: 300,
    width: 600,
    height: 400,
};

fn snapping() -> Stage {
    Stage::new(infos(1), Brush::default(), vec![Some(vec![WINDOW])])
}

#[test]
fn picking_a_tool_draws_inside_and_keeps_the_toolbar() {
    let mut stage = selected(1);
    click(&mut stage, ToolbarButton::Tool(Tool::Rect));
    assert_eq!(stage.tool(), Some(Tool::Rect));
    stage.handle(0, down(p(120, 120)));
    move_to(&mut stage, 0, p(200, 180));
    assert!(stage.toolbar_on(0).is_some());
    assert!(stage.handles_shown());
    stage.handle(0, up(p(200, 180)));
    assert_eq!(stage.annotations().visible().count(), 1);
    assert_eq!(stage.selection_on(0), Some(SELECTED));
}

#[test]
fn clicking_the_current_tool_puts_it_down() {
    let mut stage = selected(1);
    click(&mut stage, ToolbarButton::Tool(Tool::Arrow));
    click(&mut stage, ToolbarButton::Tool(Tool::Arrow));
    assert_eq!(stage.tool(), None);
}

#[test]
fn releasing_off_the_button_does_not_click_it() {
    let mut stage = selected(1);
    let at = button_center(&stage, ToolbarButton::Tool(Tool::Rect));
    stage.handle(0, down(at));
    stage.handle(0, up(p(900, 900)));
    assert_eq!(stage.tool(), None);
}

#[test]
fn annotations_lock_the_selection_and_undo_unlocks_it() {
    let mut stage = selected(1);
    assert!(!stage.button_enabled(ToolbarButton::Undo));
    click(&mut stage, ToolbarButton::Tool(Tool::Mosaic));
    drag(&mut stage, 0, p(150, 150), p(160, 150));
    assert!(stage.button_enabled(ToolbarButton::Undo));
    click(&mut stage, ToolbarButton::Tool(Tool::Mosaic));
    assert!(stage.handle(0, down(p(150, 150))).is_empty());
    assert!(stage.handle(0, down(p(900, 900))).is_empty());
    assert_eq!(
        stage.handle(0, Input::Key(Key::Undo)),
        vec![Effect::Redraw(0)]
    );
    assert!(!stage.annotations().any());
    assert!(stage.handle(0, Input::Key(Key::Undo)).is_empty());
}

#[test]
fn a_tiny_stroke_is_dropped() {
    let mut stage = selected(1);
    click(&mut stage, ToolbarButton::Tool(Tool::Rect));
    drag(&mut stage, 0, p(150, 150), p(151, 151));
    assert!(!stage.annotations().any());
}

#[test]
fn choosing_a_brush_saves_it_once() {
    let mut stage = selected(1);
    click(&mut stage, ToolbarButton::Tool(Tool::Mosaic));
    let effects = click(&mut stage, ToolbarButton::Brush(Brush::Large));
    assert!(effects.contains(&Effect::SaveBrush(Brush::Large)));
    assert_eq!(stage.brush(), Brush::Large);
    let again = click(&mut stage, ToolbarButton::Brush(Brush::Large));
    assert!(!again.contains(&Effect::SaveBrush(Brush::Large)));
}

#[test]
fn ink_buttons_switch_the_colour() {
    let mut stage = selected(1);
    click(&mut stage, ToolbarButton::Tool(Tool::Arrow));
    click(&mut stage, ToolbarButton::Ink(Ink::Blue));
    assert_eq!(stage.ink(), Ink::Blue);
    assert!(stage.button_active(ToolbarButton::Ink(Ink::Blue)));
}

#[test]
fn the_toolbar_swallows_right_clicks_and_double_clicks() {
    let mut stage = selected(1);
    let at = button_center(&stage, ToolbarButton::Undo);
    let right = Input::PointerUp {
        point: at,
        button: Button::Right,
    };
    assert!(stage.handle(0, right).is_empty());
    assert_eq!(stage.selection_on(0), Some(SELECTED));
    let double = stage.handle(0, Input::DoubleClick { point: at });
    assert_eq!(double, vec![Effect::CaptureMouse, Effect::Redraw(0)]);
}

#[test]
fn right_click_clears_annotations_and_the_tool() {
    let mut stage = selected(1);
    click(&mut stage, ToolbarButton::Tool(Tool::Rect));
    drag(&mut stage, 0, p(120, 120), p(200, 180));
    stage.handle(0, right_click());
    assert_eq!(stage.tool(), None);
    assert!(!stage.annotations().any());
}

#[test]
fn cancel_and_done_buttons_end_the_session_and_busy_disables_all() {
    let mut stage = selected(1);
    assert!(click(&mut stage, ToolbarButton::Cancel).contains(&Effect::Cancel));
    let done = click(&mut stage, ToolbarButton::Done);
    assert!(done.contains(&Effect::Commit {
        screen: 0,
        rect: SELECTED
    }));
    assert!(!stage.button_enabled(ToolbarButton::Cancel));
}

#[test]
fn hovering_a_window_highlights_it_and_a_click_selects_it() {
    let mut stage = snapping();
    move_to(&mut stage, 0, p(500, 400));
    assert_eq!(stage.snap_hover(0), Some(WINDOW));
    drag(&mut stage, 0, p(500, 400), p(502, 401));
    assert_eq!(stage.selection_on(0), Some(WINDOW));
    assert_eq!(stage.snap_hover(0), None);
}

#[test]
fn a_late_window_snapshot_redraws_the_screen_under_the_pointer() {
    // 窗口快照在覆盖层现身后才补上：之前不吸附，补上时指针所在屏重画出高亮。
    let mut stage = stage(1);
    move_to(&mut stage, 0, p(500, 400));
    assert_eq!(stage.snap_hover(0), None);
    assert_eq!(
        stage.set_windows(vec![Some(vec![WINDOW])]),
        vec![Effect::Redraw(0)]
    );
    assert_eq!(stage.snap_hover(0), Some(WINDOW));
}

#[test]
fn a_click_on_empty_desktop_selects_the_whole_screen() {
    let mut stage = snapping();
    drag(&mut stage, 0, p(10, 10), p(10, 10));
    let full = Rect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    };
    assert_eq!(stage.selection_on(0), Some(full));
}

#[test]
fn a_click_outside_an_existing_selection_does_not_snap() {
    let mut stage = snapping();
    drag(&mut stage, 0, p(100, 100), p(300, 200));
    drag(&mut stage, 0, p(500, 400), p(500, 400));
    assert_eq!(stage.selection_on(0), None);
}

#[test]
fn the_magnifier_follows_the_pointer_only_when_selecting() {
    let mut stage = stage(1);
    let effects = move_to(&mut stage, 0, p(50, 60));
    assert!(effects.contains(&Effect::Redraw(0)));
    assert_eq!(stage.magnifier_on(0), Some(p(50, 60)));
    let mut stage = selected(1);
    move_to(&mut stage, 0, p(150, 150));
    assert_eq!(stage.magnifier_on(0), None);
    stage.handle(0, down(p(300, 200)));
    assert_eq!(stage.magnifier_on(0), Some(p(300, 200)));
    stage.handle(0, up(p(300, 200)));
    stage.handle(0, down(p(150, 150)));
    assert_eq!(stage.magnifier_on(0), None);
}

#[test]
fn the_magnifier_targets_a_pixel_inside_the_screen() {
    let mut stage = stage(1);
    move_to(&mut stage, 0, p(5000, -10));
    assert_eq!(stage.magnifier_on(0), Some(p(1919, 0)));
}

#[test]
fn leaving_a_screen_erases_its_magnifier() {
    let mut stage = stage(2);
    move_to(&mut stage, 0, p(50, 60));
    assert!(move_to(&mut stage, 1, p(50, 60)).contains(&Effect::Redraw(0)));
}

#[test]
fn c_copies_the_colour_and_flashes_copied() {
    let mut stage = stage(1);
    move_to(&mut stage, 0, p(50, 60));
    let effects = stage.handle(0, Input::Key(Key::CopyColor));
    assert_eq!(
        effects.first(),
        Some(&Effect::CopyColor {
            screen: 0,
            point: p(50, 60)
        })
    );
    assert!(stage.copied());
    stage.handle(0, Input::Timer(Timer::CopiedFlash));
    assert!(!stage.copied());
}

#[test]
fn c_does_nothing_while_annotating_text() {
    let mut stage = selected(1);
    click(&mut stage, ToolbarButton::Tool(Tool::Text));
    move_to(&mut stage, 0, p(150, 150));
    assert!(stage.handle(0, Input::Key(Key::CopyColor)).is_empty());
    assert!(!stage.copied());
}

#[test]
fn losing_capture_mid_drag_finishes_at_the_last_pointer() {
    let mut stage = stage(1);
    stage.handle(0, down(p(100, 100)));
    move_to(&mut stage, 0, p(300, 200));
    stage.handle(0, Input::CaptureLost);
    assert!(stage.idle());
    assert_eq!(stage.selection_on(0), Some(SELECTED));
    // 我们自己松开捕获时也会收到：没在拖动就什么也不做。
    assert!(stage.handle(0, Input::CaptureLost).is_empty());
}

#[test]
fn hovering_a_button_shows_its_tooltip_after_the_delay() {
    let mut stage = selected(1);
    let at = button_center(&stage, ToolbarButton::Undo);
    let effects = move_to(&mut stage, 0, at);
    assert!(effects.contains(&Effect::StartTimer {
        screen: 0,
        timer: Timer::Tooltip,
        ms: TOOLTIP_DELAY_MS
    }));
    assert_eq!(stage.hovered(), Some(ToolbarButton::Undo));
    assert_eq!(stage.tooltip(), None);
    stage.handle(0, Input::Timer(Timer::Tooltip));
    assert_eq!(stage.tooltip(), Some(ToolbarButton::Undo));
    move_to(&mut stage, 0, p(900, 900));
    assert_eq!(stage.tooltip(), None);
}
