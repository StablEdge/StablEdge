//! 要不要开鼠标上报、哪些鼠标事件当噪声丢掉。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent};

use super::*;

fn mouse(kind: MouseEventKind) -> Event {
    Event::Mouse(MouseEvent {
        kind,
        column: 3,
        row: 4,
        modifiers: KeyModifiers::NONE,
    })
}

#[test]
fn on_by_default_off_with_flag_or_legacy_console() {
    assert!(wanted(false, false));
    assert!(!wanted(true, false));
    assert!(!wanted(false, true));
    assert!(!wanted(true, true));
}

#[test]
fn only_vertical_wheel_is_kept() {
    assert!(!is_noise(&mouse(MouseEventKind::ScrollUp)));
    assert!(!is_noise(&mouse(MouseEventKind::ScrollDown)));
    for kind in [
        MouseEventKind::Moved,
        MouseEventKind::Down(MouseButton::Left),
        MouseEventKind::Up(MouseButton::Right),
        MouseEventKind::Drag(MouseButton::Left),
        MouseEventKind::ScrollLeft,
        MouseEventKind::ScrollRight,
    ] {
        assert!(is_noise(&mouse(kind)), "{kind:?}");
    }
}

#[test]
fn keys_and_paste_are_not_noise() {
    let key = KeyEvent::new(KeyCode::PageUp, KeyModifiers::NONE);
    assert!(!is_noise(&Event::Key(key)));
    assert!(!is_noise(&Event::Paste("x".to_owned())));
}

#[test]
fn disable_without_enable_is_a_no_op() {
    disable();
    disable();
}
