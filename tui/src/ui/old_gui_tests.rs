//! 旧版图形版说明页：各种窗口大小都画得出来、不 panic；够大时整页文字都在，「按任意键退出」一直看得见。

use std::sync::mpsc;

use ratatui::backend::TestBackend;
use ratatui::buffer::Buffer;
use ratatui::Terminal;

use super::{body, CARD_CHROME, CARD_W, KEY_PRESS_ANY_KEY, KEY_TITLE};
use crate::app::{App, Screen};
use crate::bridge::Fallback;
use crate::host_probe::old_gui_summary;
use crate::i18n::t;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};
use crate::ui::{draw, MIN_COLS, MIN_ROWS};

/// 关掉动效的渲染档（正常显示）。
const STILL: RenderProfile = RenderProfile {
    legacy: false,
    reduce_motion: true,
    wide_ambiguous: false,
};
/// Full 字形档不折 ASCII，比对文字方便；Basic 档和老式控制台兼容显示另跑一遍只看不 panic。
const FULL: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: STILL,
};
const BASIC: Theme = Theme {
    glyph_set: GlyphSet::Basic,
    ..FULL
};
const CONHOST: Theme = Theme {
    profile: RenderProfile {
        legacy: true,
        wide_ambiguous: true,
        ..STILL
    },
    ..BASIC
};

fn old_gui_app(theme: Theme) -> App {
    let mut app = App::new(None, theme, mpsc::channel(), Fallback::Occupied);
    app.screen = Screen::OldGui;
    app
}

fn render(app: &mut App, w: u16, h: u16) -> Buffer {
    let mut term = Terminal::new(TestBackend::new(w, h)).unwrap();
    term.draw(|frame| draw(frame, app)).unwrap();
    term.backend().buffer().clone()
}

/// 整屏的字连成一串、去掉空格（宽字符后面那一格是空格；中英文都能比）。
fn screen_text(buf: &Buffer) -> String {
    buf.content
        .iter()
        .map(|cell| cell.symbol())
        .collect::<String>()
        .replace(' ', "")
}

fn squeeze(text: &str) -> String {
    text.replace(' ', "")
}

#[test]
fn renders_at_every_size_without_panicking() {
    let sizes = [
        (0, 0),
        (1, 1),
        (MIN_COLS - 1, MIN_ROWS),
        (MIN_COLS, MIN_ROWS),
        (80, 24),
        (120, 40),
        (400, 200),
    ];
    for theme in [FULL, BASIC, CONHOST] {
        let mut app = old_gui_app(theme);
        for (w, h) in sizes {
            render(&mut app, w, h);
        }
        for h in MIN_ROWS..=30 {
            render(&mut app, MIN_COLS, h);
        }
    }
}

#[test]
fn press_any_key_stays_visible_even_when_the_card_is_cut() {
    let hint = squeeze(&t(KEY_PRESS_ANY_KEY));
    for (w, h) in [(MIN_COLS, MIN_ROWS), (80, 24), (120, 40)] {
        let text = screen_text(&render(&mut old_gui_app(FULL), w, h));
        assert!(text.contains(&hint), "{w}x{h}");
        assert!(text.contains(&squeeze(&t(KEY_TITLE))), "{w}x{h}");
    }
}

#[test]
fn a_large_window_shows_every_line_within_the_card() {
    let text = screen_text(&render(&mut old_gui_app(FULL), 120, 40));
    let inner = usize::from(CARD_W - CARD_CHROME);
    let lines = body(&FULL, inner);
    // 检测到什么、为什么、两个办法、刚打开新版时怎么办，少说也有这么多行。
    assert!(lines.len() >= 8, "{}", lines.len());
    for line in &lines {
        // 左边距一格 + 正文，右边留一格。
        assert!(line.width() <= inner + 1, "{line:?}");
        let row: String = line.spans.iter().map(|s| s.content.as_ref()).collect();
        assert!(text.contains(&squeeze(&row)), "{row}");
    }
    let summary = squeeze(&old_gui_summary());
    let shown: String = lines
        .iter()
        .flat_map(|l| l.spans.iter().map(|s| s.content.as_ref()))
        .collect();
    assert!(squeeze(&shown).contains(&summary));
}
