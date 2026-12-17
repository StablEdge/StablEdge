//! 对话区滚动：按键判定、滚轮去向，以及 PgUp / Shift+↑ 不会被前面的处理器吃掉。

use std::sync::mpsc;

use crossterm::event::{
    Event, KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind,
};

use super::*;
use crate::app::{ModePicker, Screen};
use crate::bridge::Fallback;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

const PAGE: usize = 10;

const THEME: Theme = Theme {
    depth: Depth::Mono,
    light: false,
    glyph_set: GlyphSet::Basic,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

fn key(code: KeyCode, modifiers: KeyModifiers) -> KeyEvent {
    KeyEvent::new(code, modifiers)
}

fn wheel(kind: MouseEventKind) -> Event {
    Event::Mouse(MouseEvent {
        kind,
        column: 0,
        row: 0,
        modifiers: KeyModifiers::NONE,
    })
}

fn chat() -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app
}

#[test]
fn page_and_line_keys() {
    let none = KeyModifiers::NONE;
    let shift = KeyModifiers::SHIFT;
    let ctrl = KeyModifiers::CONTROL;
    assert_eq!(
        key_scroll(&key(KeyCode::PageUp, none), PAGE, false),
        Some(Scroll::Up(PAGE))
    );
    assert_eq!(
        key_scroll(&key(KeyCode::PageDown, none), PAGE, false),
        Some(Scroll::Down(PAGE))
    );
    assert_eq!(
        key_scroll(&key(KeyCode::Up, shift), PAGE, false),
        Some(Scroll::Up(LINE_STEP))
    );
    assert_eq!(
        key_scroll(&key(KeyCode::Down, shift), PAGE, true),
        Some(Scroll::Down(LINE_STEP))
    );
    assert_eq!(
        key_scroll(&key(KeyCode::Home, ctrl), PAGE, false),
        Some(Scroll::Top)
    );
    assert_eq!(
        key_scroll(&key(KeyCode::End, ctrl), PAGE, false),
        Some(Scroll::Bottom)
    );
}

#[test]
fn plain_arrows_and_home_with_text_stay_with_the_editor() {
    let none = KeyModifiers::NONE;
    for empty in [true, false] {
        assert_eq!(key_scroll(&key(KeyCode::Up, none), PAGE, empty), None);
        assert_eq!(key_scroll(&key(KeyCode::Down, none), PAGE, empty), None);
    }
    assert_eq!(key_scroll(&key(KeyCode::Home, none), PAGE, false), None);
    assert_eq!(key_scroll(&key(KeyCode::End, none), PAGE, false), None);
    assert_eq!(
        key_scroll(&key(KeyCode::Home, none), PAGE, true),
        Some(Scroll::Top)
    );
}

#[test]
fn wheel_goes_to_chat_list_overlay_or_nowhere() {
    let up = MouseEventKind::ScrollUp;
    let down = MouseEventKind::ScrollDown;
    assert_eq!(
        wheel_route(up, OverlayKind::None),
        Wheel::Chat(Scroll::Up(WHEEL_LINES))
    );
    assert_eq!(
        wheel_route(down, OverlayKind::None),
        Wheel::Chat(Scroll::Down(WHEEL_LINES))
    );
    assert_eq!(wheel_route(up, OverlayKind::List), Wheel::Key(KeyCode::Up));
    assert_eq!(
        wheel_route(down, OverlayKind::List),
        Wheel::Key(KeyCode::Down)
    );
    assert_eq!(wheel_route(up, OverlayKind::Static), Wheel::Ignore);
}

#[test]
fn clicks_drags_and_moves_are_ignored() {
    let kinds = [
        MouseEventKind::Down(MouseButton::Left),
        MouseEventKind::Up(MouseButton::Left),
        MouseEventKind::Drag(MouseButton::Left),
        MouseEventKind::Moved,
        MouseEventKind::ScrollLeft,
        MouseEventKind::ScrollRight,
    ];
    for kind in kinds {
        for overlay in [OverlayKind::None, OverlayKind::List, OverlayKind::Static] {
            assert_eq!(wheel_route(kind, overlay), Wheel::Ignore, "{kind:?}");
        }
    }
}

#[test]
fn overlays_are_classified() {
    assert_eq!(overlay_kind(None), OverlayKind::None);
    assert_eq!(overlay_kind(Some(&Overlay::Help)), OverlayKind::Static);
    let mode = Overlay::Mode(ModePicker { cursor: 0 });
    assert_eq!(overlay_kind(Some(&mode)), OverlayKind::List);
}

#[test]
fn apply_clamps_and_bottom_clears_unseen() {
    let mut t = Transcript::default();
    apply(&mut t, Scroll::Down(5));
    assert_eq!(t.scroll, 0);
    apply(&mut t, Scroll::Up(WHEEL_LINES));
    assert_eq!(t.scroll, WHEEL_LINES);
    apply(&mut t, Scroll::Top);
    apply(&mut t, Scroll::Up(usize::MAX));
    assert_eq!(t.scroll, TOP);
    t.unseen = true;
    apply(&mut t, Scroll::Bottom);
    assert_eq!((t.scroll, t.unseen), (0, false));
}

#[test]
fn page_up_reaches_the_chat_with_text_in_the_editor() {
    let mut app = chat();
    app.editor.insert_str("draft");
    app.on_input(Event::Key(key(KeyCode::PageUp, KeyModifiers::NONE)));
    assert_eq!(app.transcript.scroll, usize::from(app.page));
    assert_eq!(app.editor.plain(), "draft");
}

#[test]
fn shift_up_scrolls_one_line_and_plain_up_does_not() {
    let mut app = chat();
    app.on_input(Event::Key(key(KeyCode::Up, KeyModifiers::NONE)));
    assert_eq!(app.transcript.scroll, 0);
    app.on_input(Event::Key(key(KeyCode::Up, KeyModifiers::SHIFT)));
    assert_eq!(app.transcript.scroll, LINE_STEP);
    app.on_input(Event::Key(key(KeyCode::Down, KeyModifiers::SHIFT)));
    assert_eq!(app.transcript.scroll, 0);
}

#[test]
fn wheel_scrolls_chat_without_overlay() {
    let mut app = chat();
    app.on_input(wheel(MouseEventKind::ScrollUp));
    app.on_input(wheel(MouseEventKind::ScrollUp));
    assert_eq!(app.transcript.scroll, 2 * WHEEL_LINES);
    app.on_input(wheel(MouseEventKind::ScrollDown));
    assert_eq!(app.transcript.scroll, WHEEL_LINES);
}

#[test]
fn wheel_moves_the_list_overlay_not_the_chat() {
    let mut app = chat();
    app.overlay = Some(Overlay::Mode(ModePicker { cursor: 0 }));
    app.on_input(wheel(MouseEventKind::ScrollDown));
    assert_eq!(app.transcript.scroll, 0);
    match &app.overlay {
        Some(Overlay::Mode(picker)) => assert_eq!(picker.cursor, 1),
        _ => panic!("mode picker should stay open"),
    }
}

#[test]
fn wheel_over_help_is_ignored() {
    let mut app = chat();
    app.overlay = Some(Overlay::Help);
    app.on_input(wheel(MouseEventKind::ScrollUp));
    assert_eq!(app.transcript.scroll, 0);
    assert!(matches!(app.overlay, Some(Overlay::Help)));
}

#[test]
fn mouse_hint_flashes_once_and_only_with_capture() {
    let mut app = chat();
    app.mouse_hint();
    assert!(app.flash.is_none());
    app.mouse = true;
    app.mouse_hint();
    assert!(app.flash.is_some());
    app.flash = None;
    app.mouse_hint();
    assert!(app.flash.is_none());
}
