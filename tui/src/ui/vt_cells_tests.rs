//! Linux 纯文字控制台逐格换字（`ui::vt_cells`）。

use std::sync::atomic::{AtomicU8, Ordering};

use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Style};
use ratatui::symbols::border;

use super::*;
use crate::term::vt::UniPair;
use crate::theme::GlyphSet;

fn font_of(chars: &str) -> FontCoverage {
    let pairs: Vec<UniPair> = chars
        .chars()
        .filter_map(|c| u16::try_from(u32::from(c)).ok())
        .map(|unicode| UniPair {
            unicode,
            _fontpos: 0,
        })
        .collect();
    FontCoverage::from_pairs(&pairs)
}

fn row(text: &str, width: u16) -> Buffer {
    let mut buf = Buffer::empty(Rect::new(0, 0, width, 1));
    buf.set_string(0, 0, text, Style::default().fg(Color::Red));
    buf
}

fn symbols(buf: &Buffer) -> Vec<String> {
    buf.content.iter().map(|c| c.symbol().to_owned()).collect()
}

/// console 档（= full 字符表）用到的所有装饰字符。
fn console_glyph_chars() -> Vec<char> {
    let g = GlyphSet::Console.glyphs();
    let mut all: Vec<&str> = vec![
        g.user,
        g.assistant,
        g.thinking,
        g.ok,
        g.fail,
        g.warn,
        g.ask,
        g.expand,
        g.dropdown,
        g.radio_on,
        g.radio_off,
        g.check_on,
        g.check_off,
        g.bar,
        g.bullet,
        g.result,
        g.chip_l,
        g.chip_r,
        g.hline,
        g.vline,
        g.file,
        g.todo,
        g.todo_active,
        g.todo_pending,
        g.subagent,
        g.retract,
        g.dot,
        g.idle,
        g.ellipsis,
        g.down,
        g.arrows_ud,
        g.arrows_lr,
        g.auto_turn,
    ];
    all.extend(g.spinner.iter().copied());
    // 用量条只有团队版有（Me 没有登录页的进度条，glyphs.rs 里这两个字段按形态挡掉）。
    #[cfg(not(feature = "me"))]
    all.extend([g.gauge_full, g.gauge_empty]);
    let b = border::ROUNDED;
    all.extend([
        b.top_left,
        b.top_right,
        b.bottom_left,
        b.bottom_right,
        b.vertical_left,
        b.horizontal_top,
    ]);
    // ASCII（`!`、`?`）一定能画，不用换。
    all.iter()
        .flat_map(|s| s.chars())
        .filter(|c| !c.is_ascii())
        .collect()
}

#[test]
fn every_console_glyph_has_an_ascii_fallback() {
    let ascii = FontCoverage::ascii_only();
    for c in console_glyph_chars() {
        let to = cell_char(c, &ascii);
        assert!(to.is_ascii(), "{c} → {to}");
        // 有明确替代的不落到 `?`。
        assert_ne!(to, PLACEHOLDER, "{c}");
    }
}

#[test]
fn covered_glyphs_are_kept_and_missing_ones_replaced() {
    let font = font_of("┌─•");
    let mut buf = row("╭─● ✦", 5);
    fit(&mut buf, &font);
    assert_eq!(symbols(&buf), ["┌", "─", "•", " ", "*"]);
}

#[test]
fn wide_text_without_glyphs_becomes_placeholders() {
    // 中文宽字符：换成 `?`，后一格补空格，样式不变；总宽度不变。
    let mut buf = row("中a", 3);
    fit(&mut buf, &FontCoverage::ascii_only());
    assert_eq!(symbols(&buf), ["?", " ", "a"]);
    assert_eq!(buf.content[1].fg, Color::Red);
}

#[test]
fn runs_of_wide_placeholders_are_packed() {
    // 一串画不了的宽字符：`?` 挤在前面，空格补在末尾，总宽度不变，后面的字不动。
    let mut buf = row("中文字a中", 9);
    let ascii = FontCoverage::ascii_only();
    assert!(fit_row(&mut buf.content, &ascii));
    assert_eq!(symbols(&buf), ["?", "?", "?", " ", " ", " ", "a", "?", " "]);
    assert!(buf.content.iter().all(|c| c.fg == Color::Red));
    // 窄字符换成 `?` 不算，也不挤。
    let mut narrow = row("дд", 2);
    assert!(!fit_row(&mut narrow.content, &ascii));
    assert_eq!(symbols(&narrow), ["?", "?"]);
}

#[test]
fn wide_seen_is_reported_once() {
    let state = AtomicU8::new(WIDE_NONE);
    assert!(!take(&state));
    state.store(WIDE_PENDING, Ordering::Relaxed);
    assert!(take(&state));
    assert!(!take(&state));
}

#[test]
fn letters_follow_the_font() {
    let cyrillic = font_of("Жж");
    let mut buf = row("Жд", 2);
    fit(&mut buf, &cyrillic);
    assert_eq!(symbols(&buf), ["Ж", "?"]);
}

#[test]
fn combining_marks_are_dropped() {
    let font = font_of("é");
    assert_eq!(replacement("e\u{301}", &font), Some('e'));
    assert_eq!(replacement("é", &font), None);
    assert_eq!(replacement("a", &font), None);
    assert_eq!(replacement("", &font), None);
}

#[test]
fn generic_symbols_fold_to_ascii() {
    // 表外的符号走通用折法；正文的引号、破折号同理。
    let ascii = FontCoverage::ascii_only();
    assert_eq!(cell_char('—', &ascii), '-');
    assert_eq!(cell_char('“', &ascii), '"');
    assert_eq!(cell_char('★', &ascii), '*');
}
