use unicode_width::UnicodeWidthStr;

use super::*;

/// 任务里点名的符号和期望的 ASCII。
const NAMED: &[(char, char)] = &[
    ('·', '-'),
    ('•', '-'),
    ('●', '*'),
    ('◆', '*'),
    ('■', '*'),
    ('○', 'o'),
    ('◇', 'o'),
    ('□', 'o'),
    ('▾', 'v'),
    ('▼', 'v'),
    ('↓', 'v'),
    ('▸', '>'),
    ('▶', '>'),
    ('→', '>'),
    ('◂', '<'),
    ('←', '<'),
    ('↑', '^'),
    ('…', '.'),
    ('×', 'x'),
    ('※', '*'),
    ('°', 'o'),
    ('±', '+'),
    ('─', '-'),
    ('━', '-'),
    ('═', '-'),
    ('│', '|'),
    ('║', '|'),
    ('┌', '+'),
    ('╭', '+'),
    ('┼', '+'),
    ('╰', '+'),
    ('├', '+'),
    ('①', '1'),
    ('⑨', '9'),
];

/// 正文里的字：汉字、全角括号、ASCII、希腊、西里尔、带附加符号的拉丁字母。
const KEEP: &str = "演示企业「」『』，。demo ABC 123 αβγΩ Жжя àéßÆ";

/// 每行的显示宽度：宽字符后面的续格不重复计。
fn row_widths(buf: &Buffer) -> Vec<usize> {
    let area = buf.area;
    (area.top()..area.bottom())
        .map(|y| {
            let mut row = String::new();
            let mut x = area.left();
            while x < area.right() {
                let symbol = buf[(x, y)].symbol();
                row.push_str(symbol);
                x += u16::try_from(symbol.width().max(1)).unwrap_or(1);
            }
            crate::text::width(&row)
        })
        .collect()
}

#[test]
fn named_symbols_become_ascii() {
    for &(from, to) in NAMED {
        assert_eq!(ascii_for(from), Some(to), "{from}");
    }
}

#[test]
fn every_grouped_symbol_maps_to_one_ascii_cell() {
    for (ascii, from) in GROUPS {
        assert!(ascii.is_ascii_graphic(), "{ascii}");
        for c in from.chars().filter(|c| c.width() == Some(1)) {
            assert_eq!(ascii_for(c), Some(*ascii), "{c}");
        }
    }
}

#[test]
fn groups_do_not_overlap() {
    let all: Vec<char> = GROUPS.iter().flat_map(|(_, from)| from.chars()).collect();
    for (i, c) in all.iter().enumerate() {
        assert!(!all[i + 1..].contains(c), "{c} 出现在两组里");
    }
}

#[test]
fn unlisted_symbols_fall_back() {
    assert_eq!(ascii_for('╱'), Some('/'));
    assert_eq!(ascii_for('▀'), Some(BLOCK_FALLBACK));
    assert_eq!(ascii_for('◐'), Some(GEOMETRIC_FALLBACK));
    assert_eq!(ascii_for('⑩'), Some(UNKNOWN));
    assert_eq!(ascii_for('¼'), Some(UNKNOWN));
}

#[test]
fn text_stays_unchanged() {
    for c in KEEP.chars() {
        assert_eq!(ascii_for(c), None, "{c}");
    }
    let mut buf = Buffer::with_lines([KEEP]);
    let before = buf.clone();
    fold(&mut buf, |_| false);
    assert_eq!(buf, before);
}

#[test]
fn continuation_cells_are_left_alone() {
    let mut buf = Buffer::with_lines(["演·示"]);
    buf[(1, 0)].set_symbol("");
    fold(&mut buf, |_| false);
    assert_eq!(buf[(0, 0)].symbol(), "演");
    assert_eq!(buf[(1, 0)].symbol(), "");
    assert_eq!(buf[(2, 0)].symbol(), "-");
    assert_eq!(buf[(3, 0)].symbol(), "示");
}

#[test]
fn mixed_rows_keep_their_width() {
    let lines = [
        "demo · 演示企业",
        "╭─ 标题 ─────╮",
        "│ ● 选中 ○ 未选 │",
        "→ 下一步… × ↑↓",
        "Ωmega ① ±3° ▾",
    ];
    let expected = Buffer::with_lines([
        "demo - 演示企业",
        "+- 标题 -----+",
        "| * 选中 o 未选 |",
        "> 下一步. x ^v",
        "Ωmega 1 +3o v",
    ]);
    let mut buf = Buffer::with_lines(lines);
    let before = row_widths(&buf);
    fold(&mut buf, |_| false);
    assert_eq!(row_widths(&buf), before);
    assert_eq!(buf, expected);
}

#[test]
fn kept_cells_are_not_folded() {
    // 二维码的半块要原样留着，其余的 █ 照样折成 #。
    let mut buf = Buffer::with_lines(["█▀█"]);
    fold(&mut buf, |cell| cell.symbol() == "▀");
    assert_eq!(buf, Buffer::with_lines(["#▀#"]));
}
