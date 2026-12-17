//! 旧版图形版在跑：启动线程报 `Startup::OldGui` 就换说明页；说明页上按任意键退出，粘贴、改窗口大小不退。

use std::sync::mpsc;

use crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};

use super::{App, Screen};
use crate::bridge::Fallback;
use crate::msg::Startup;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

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

fn app() -> App {
    App::new(None, THEME, mpsc::channel(), Fallback::Occupied)
}

fn old_gui_page() -> App {
    let mut app = app();
    app.screen = Screen::OldGui;
    app
}

#[test]
fn legacy_host_switches_to_the_explanation_page() {
    let mut app = app();
    app.on_startup(Startup::OldGui);
    assert!(matches!(app.screen, Screen::OldGui));
    assert!(!app.quit);
}

#[test]
fn any_key_quits_the_explanation_page() {
    let keys = [
        KeyEvent::new(KeyCode::Char('x'), KeyModifiers::NONE),
        KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE),
        KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE),
        KeyEvent::new(KeyCode::F(1), KeyModifiers::NONE),
        KeyEvent::new(KeyCode::Char('c'), KeyModifiers::CONTROL),
    ];
    for key in keys {
        let mut app = old_gui_page();
        app.on_input(Event::Key(key));
        assert!(app.quit, "{key:?}");
    }
}

#[test]
fn paste_and_resize_do_not_quit_the_explanation_page() {
    let mut app = old_gui_page();
    app.on_input(Event::Paste("text".to_owned()));
    app.on_input(Event::Resize(80, 24));
    assert!(!app.quit);
    assert!(matches!(app.screen, Screen::OldGui));
}
