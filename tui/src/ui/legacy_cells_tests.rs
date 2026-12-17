use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::Style;
use unicode_width::UnicodeWidthStr;

use super::*;

fn buffer(width: u16, height: u16, lines: &[&str]) -> Buffer {
    let mut buf = Buffer::empty(Rect::new(0, 0, width, height));
    for (y, line) in lines.iter().enumerate() {
        buf.set_string(0, y as u16, line, Style::default());
    }
    buf
}

fn symbols(buf: &Buffer, y: u16) -> Vec<String> {
    (0..buf.area.width)
        .map(|x| buf[(x, y)].symbol().to_string())
        .collect()
}

/// 每个格子（连同它占住的续格）按保守宽度都放得下：整行不会超出终端宽度。
fn assert_row_fits(buf: &Buffer, y: u16) {
    let row = symbols(buf, y);
    let mut x = 0;
    let mut total = 0;
    while x < row.len() {
        let slot = row[x].width().max(1);
        let drawn = row[x].chars().next().map_or(1, conservative_width).max(1);
        assert!(
            drawn <= slot,
            "cell {x} {:?} needs {drawn} > {slot}",
            row[x]
        );
        total += drawn;
        x += slot;
    }
    assert!(total <= row.len());
}

#[test]
fn conservative_width_counts_risky_chars_as_two() {
    assert_eq!(conservative_width('中'), 2);
    assert_eq!(conservative_width('，'), 2);
    assert_eq!(conservative_width('·'), 2);
    assert_eq!(conservative_width('α'), 2);
    assert_eq!(conservative_width('😀'), 2);
    assert_eq!(conservative_width('✅'), 2);
    assert_eq!(conservative_width('\u{E0B0}'), 2);
    assert_eq!(conservative_width('a'), 1);
    assert_eq!(conservative_width('\u{301}'), 0);
}

#[test]
fn emoji_and_private_use_ranges() {
    assert!(is_emoji('😀'));
    assert!(is_emoji('⭐'));
    assert!(is_emoji('⏰'));
    assert!(!is_emoji('中'));
    assert!(is_private_use('\u{E000}'));
    assert!(is_private_use('\u{F0001}'));
    assert!(!is_private_use('a'));
}

#[test]
fn fit_replaces_ambiguous_and_emoji_with_ascii() {
    let mut buf = buffer(10, 1, &["a·b😀c"]);
    fit(&mut buf, true, |_| false);
    let row = symbols(&buf, 0);
    assert_eq!(row[0], "a");
    assert_eq!(row[1], "-");
    assert_eq!(row[2], "b");
    assert_eq!(row[3], "?");
    assert_eq!(row[4], " ");
    assert_eq!(row[5], "c");
    assert_row_fits(&buf, 0);
}

#[test]
fn fit_keeps_chinese_and_ascii() {
    let mut buf = buffer(8, 2, &["中文，ab"]);
    fit(&mut buf, true, |_| false);
    assert_eq!(symbols(&buf, 0)[..7].concat(), "中 文 ， a");
    assert_row_fits(&buf, 0);
}

#[test]
fn fit_mixed_row_never_exceeds_width() {
    let mut buf = buffer(24, 2, &["中·α😀\u{E0B0}abc→Д×…", "👨\u{200D}👩 ok"]);
    fit(&mut buf, true, |_| false);
    assert_row_fits(&buf, 0);
    assert_row_fits(&buf, 1);
    assert_eq!(symbols(&buf, 1)[0], "?");
}

#[test]
fn fit_without_wide_ambiguous_keeps_letters() {
    let mut buf = buffer(6, 2, &["Дα·"]);
    fit(&mut buf, false, |_| false);
    assert_eq!(symbols(&buf, 0)[..3].concat(), "Дα·");
    let mut wide = buffer(6, 2, &["Дα"]);
    fit(&mut wide, true, |_| false);
    assert_eq!(symbols(&wide, 0)[..2].concat(), "??");
}

#[test]
fn fit_skips_cells_the_caller_keeps() {
    // ▄ 是歧义宽度：平时换成 ASCII；调用方说要留（实测过一列宽的二维码）就原样不动。
    let mut buf = buffer(6, 2, &["▄▄"]);
    fit(&mut buf, true, |_| false);
    assert_ne!(symbols(&buf, 0)[0], "▄");
    let mut kept = buffer(6, 2, &["▄▄"]);
    fit(&mut kept, true, |cell| cell.symbol() == "▄");
    assert_eq!(symbols(&kept, 0)[..2].concat(), "▄▄");
}

#[test]
fn fit_drops_combining_marks() {
    let mut buf = buffer(4, 2, &["e\u{301}x"]);
    fit(&mut buf, true, |_| false);
    assert_eq!(symbols(&buf, 0)[..2].concat(), "ex");
}

#[test]
fn fit_leaves_bottom_right_blank() {
    let mut buf = buffer(3, 2, &["abc", "def"]);
    fit(&mut buf, true, |_| false);
    assert_eq!(symbols(&buf, 1).concat(), "de ");
    assert_eq!(symbols(&buf, 0).concat(), "abc");

    let mut wide = buffer(4, 1, &["ab中"]);
    fit(&mut wide, true, |_| false);
    assert_eq!(symbols(&wide, 0).concat(), "ab  ");
}

#[test]
fn split_wide_blanks_char_whose_tail_is_covered() {
    let mut buf = buffer(6, 1, &["中文ab"]);
    buf[(1u16, 0u16)].set_symbol("|");
    split_wide(&mut buf);
    let row = symbols(&buf, 0);
    assert_eq!(row[0], " ");
    assert_eq!(row[1], "|");
    assert_eq!(row[2], "文");
    assert_eq!(row[4], "a");
}

#[test]
fn split_wide_keeps_intact_wide_chars() {
    let mut buf = buffer(6, 1, &["中文ab"]);
    split_wide(&mut buf);
    assert_eq!(symbols(&buf, 0).concat(), "中 文 ab");
}
