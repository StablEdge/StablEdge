//! 右侧对话栏：什么时候出现、标记怎么选、标题怎么截、序号和 `app.listed` 对不对得上。

use std::sync::mpsc;

use ratatui::backend::TestBackend;
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::Terminal;

use super::*;
use crate::app::{App, Screen, ThreadRef};
use crate::bridge::Fallback;
use crate::text::width;
use crate::theme::{Depth, GlyphSet, RenderProfile};

/// 对话区：状态栏下面一行起、20 行高。
const BODY: Rect = Rect {
    x: 0,
    y: 1,
    width: 160,
    height: 20,
};
const HEIGHT: u16 = 30;
/// 完整字形档（basic 档出帧前会把 `…` 折成 ASCII，比对提示文字不方便）、关掉动效。
const STILL: Theme = Theme {
    depth: Depth::Mono,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

#[test]
fn shows_from_150_columns_only() {
    // 阈值是 app::sidebar::SIDEBAR_MIN_WIDTH（150）。
    assert_eq!(sidebar_rect(149, BODY, true), None);
    let rect = sidebar_rect(150, BODY, true).expect("150 columns fit the sidebar");
    // 正文 x = 1、宽 120，空一列后开始，右边留一列。
    assert_eq!(rect.x, BODY_X + WIDE_BODY + GAP);
    assert_eq!(rect.right(), 150 - RIGHT_MARGIN);
    assert_eq!((rect.y, rect.height), (BODY.y, BODY.height));
    assert!(rect.width >= 26);
}

#[test]
fn hidden_when_switched_off_or_body_empty() {
    assert_eq!(sidebar_rect(200, BODY, false), None);
    let flat = Rect { height: 0, ..BODY };
    assert_eq!(sidebar_rect(200, flat, true), None);
}

#[test]
fn running_wins_over_unread() {
    assert_eq!(marker(true, true), Marker::Running);
    assert_eq!(marker(true, false), Marker::Running);
    assert_eq!(marker(false, true), Marker::Unread);
    assert_eq!(marker(false, false), Marker::Plain);
}

#[test]
fn unread_glyph_never_looks_like_a_spinner_frame() {
    let full = GlyphSet::Full.glyphs();
    assert_eq!(unread_glyph(full, true), full.bullet);
    let basic = GlyphSet::Basic.glyphs();
    assert!(!basic.spinner.contains(&unread_glyph(basic, true)));
    assert_eq!(unread_glyph(basic, false), basic.bullet);
}

#[test]
fn titles_truncate_by_display_width() {
    // 「中」算 2 列：10 列放 4 个字加省略号。
    let fitted = fit_title("中文标题很长很长很长", "untitled", 10);
    assert!(width(&fitted) <= 10);
    assert!(fitted.ends_with('…'));
    assert_eq!(fit_title("short", "untitled", 10), "short");
    assert_eq!(fit_title("  ", "untitled", 10), "untitled");
    assert_eq!(fit_title("a\nb", "untitled", 10), "a b");
}

#[test]
fn overflow_keeps_last_row_for_the_rest() {
    assert_eq!(fit_rows(3, 5), (3, 0));
    assert_eq!(fit_rows(5, 5), (5, 0));
    assert_eq!(fit_rows(8, 5), (4, 4));
    assert_eq!(fit_rows(8, 1), (0, 8));
    assert_eq!(fit_rows(8, 0), (0, 8));
}

#[test]
fn ordinals_match_use_command() {
    // `/use 序号` 取 `listed[n - 1]`。
    for index in 0..5 {
        assert_eq!(ordinal(index) - 1, index);
    }
}

fn thread(id: &str, title: &str) -> ThreadRef {
    ThreadRef {
        id: id.to_owned(),
        title: title.to_owned(),
        workspace: None,
    }
}

fn chat_app() -> App {
    let mut app = App::new(None, STILL, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.listed = vec![
        thread("a", "alpha"),
        thread("b", "bravo"),
        thread("c", "charlie"),
    ];
    app.thread = Some(thread("b", "bravo"));
    app
}

fn render(app: &mut App, w: u16) -> Buffer {
    let mut term = Terminal::new(TestBackend::new(w, HEIGHT)).unwrap();
    term.draw(|frame| super::super::draw(frame, app)).unwrap();
    term.backend().buffer().clone()
}

/// 一行的字：宽字符后半格跳过，中文提示能整句比对。
fn row_text(buf: &Buffer, y: u16, from: u16) -> String {
    let mut out = String::new();
    let mut x = from;
    while x < buf.area.right() {
        let symbol = buf[(x, y)].symbol();
        out.push_str(symbol);
        x += u16::try_from(width(symbol).max(1)).unwrap_or(1);
    }
    out
}

fn sidebar_rows(buf: &Buffer) -> Vec<String> {
    let x = BODY_X + WIDE_BODY + GAP;
    (0..buf.area.bottom())
        .map(|y| row_text(buf, y, x))
        .collect()
}

#[test]
fn rows_number_listed_in_order() {
    let mut app = chat_app();
    let rows = sidebar_rows(&render(&mut app, 160));
    let find = |needle: &str| rows.iter().position(|row| row.contains(needle));
    let alpha = find("1. alpha").expect("first listed row");
    let bravo = find("2. bravo").expect("second listed row");
    let charlie = find("3. charlie").expect("third listed row");
    assert!(alpha < bravo && bravo < charlie);
}

#[test]
fn empty_title_uses_placeholder() {
    let mut app = chat_app();
    app.listed[2].title = String::new();
    let rows = sidebar_rows(&render(&mut app, 160));
    let untitled = t(KEY_UNTITLED);
    assert!(rows
        .iter()
        .any(|row| row.contains(&format!("3. {untitled}"))));
}

#[test]
fn nothing_drawn_at_149_columns_or_when_off() {
    let mut app = chat_app();
    let narrow = render(&mut app, 149);
    assert!(!sidebar_rows(&narrow)
        .iter()
        .any(|row| row.contains("1. alpha")));
    let mut app = chat_app();
    app.sidebar.on = false;
    let off = render(&mut app, 160);
    assert!(!sidebar_rows(&off)
        .iter()
        .any(|row| row.contains("1. alpha")));
}

#[test]
fn marks_running_and_unread_rows() {
    let mut app = chat_app();
    app.sidebar.running.insert("a".to_owned());
    app.sidebar.unread.insert("a".to_owned());
    app.sidebar.unread.insert("c".to_owned());
    let rows = sidebar_rows(&render(&mut app, 160));
    let glyphs = STILL.glyphs();
    // 动效关掉：在跑是静态圆点；同时未读时只显示在跑。
    assert!(rows
        .iter()
        .any(|row| row.contains(&format!("{} 1. alpha", glyphs.dot))));
    assert!(rows
        .iter()
        .any(|row| row.contains(&format!("{} 3. charlie", glyphs.bullet))));
    // 没有标记的行前面是空格。
    assert!(rows.iter().any(|row| row.contains("  2. bravo")));
}

#[test]
fn own_turn_marks_current_thread_running() {
    let mut app = chat_app();
    app.turn = Some(crate::app::Turn::new(
        "s".to_owned(),
        crate::mode::Mode::default(),
    ));
    let rows = sidebar_rows(&render(&mut app, 160));
    let glyphs = STILL.glyphs();
    assert!(rows
        .iter()
        .any(|row| row.contains(&format!("{} 2. bravo", glyphs.dot))));
}

#[test]
fn overflow_writes_more_line() {
    let mut app = chat_app();
    app.listed = (0..40)
        .map(|i| thread(&format!("t{i}"), &format!("thread {i}")))
        .collect();
    let rows = sidebar_rows(&render(&mut app, 160));
    let joined = rows.join("\n");
    assert!(joined.contains("1. thread 0"));
    assert!(!joined.contains("thread 39"));
    let more = (1..40).any(|n| joined.contains(&t!(KEY_MORE, count = n)));
    assert!(more, "last row says how many are left");
}

#[test]
fn empty_list_shows_hint() {
    let mut app = chat_app();
    app.listed.clear();
    app.thread = None;
    let joined = sidebar_rows(&render(&mut app, 160)).join("\n");
    assert!(joined.contains(&t(KEY_EMPTY)));
    assert!(joined.contains(&t(KEY_NEW)));
}
