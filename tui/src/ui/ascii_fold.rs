//! 出帧前把歧义宽度符号折成 ASCII（非 Full 字形档用）。
//!
//! 老控制台（conhost，中文代码页 936）把 · ● … │ × → 这类东亚「歧义宽度」字符画成两格，
//! 吃掉后面一个字；排版（[`crate::text`]）按一格算。界面文案、宿主和模型送来的文字里都会有，
//! 只改符号表兜不住，所以在整帧画完后逐格换成一个 ASCII 字符：一格对一格，排版和光标都不变。
//! 只动标点、符号、箭头、框线、几何形状；希腊、西里尔等字母属于正文，保持原样。

use std::ops::RangeInclusive;

use ratatui::buffer::{Buffer, Cell};
use unicode_width::UnicodeWidthChar;

/// 明确列出的折法：每组是「换成的 ASCII，要换的字符」。▾ ▸ ◂ 按 Unicode 算中性宽度，
/// 但和 ▼ ▶ ◀ 同属 Full 档才有的字形，也一并折掉。
const GROUPS: &[(char, &str)] = &[
    ('-', "·•‐–—―‧‾↔\u{AD}"),
    ('*', "●◆■▪◈◉※★☆♠♣♥♦"),
    ('o', "○◇□▫◎°"),
    ('v', "▾▼▽↓∨"),
    ('>', "▸▶▷→⇒≥"),
    ('<', "◂◀◁←≤"),
    ('^', "↑▲△∧"),
    ('.', "…‥․"),
    ('x', "×"),
    ('+', "±†‡"),
    ('|', "▌▐‖↕∣∥"),
    ('\'', "‘’′´"),
    ('"', "“”″¨"),
    ('`', "‵"),
    ('/', "÷↗↙"),
    ('\\', "↖↘"),
    ('~', "≈∼"),
    ('=', "≡⇔"),
    ('#', "≠№█"),
    (':', "∶"),
    ('%', "‰℅"),
    ('!', "¡"),
    ('?', "¿"),
    (',', "¸"),
    ('$', "¤"),
    ('C', "℃"),
    ('F', "℉"),
    ('R', "®"),
    ('S', "§"),
    ('P', "¶"),
    ('T', "™"),
    ('l', "ℓ"),
    ('1', "¹"),
    ('2', "²"),
    ('3', "³"),
];

/// 框线区块：整块都是线条，不论宽度属性都折。
const BOX_DRAWING: RangeInclusive<char> = '\u{2500}'..='\u{257F}';
/// 框线里的横线类（含虚线、双线、半截线）。
const BOX_HORIZONTAL: &str = "─━┄┅┈┉╌╍═╴╶╸╺╼╾";
/// 框线里的竖线类。
const BOX_VERTICAL: &str = "│┃┆┇┊┋╎╏║╵╷╹╻╽╿";
/// 框线里的斜线：╱ ╲ ╳。
const BOX_DIAGONAL: [(char, char); 3] = [('╱', '/'), ('╲', '\\'), ('╳', 'x')];
const BOX_H: char = '-';
const BOX_V: char = '|';
/// 角、丁字、十字。
const BOX_JOINT: char = '+';

/// 拉丁补充里的符号区（字母 à é ß 等保留）。
const LATIN1: RangeInclusive<char> = '\u{00A0}'..='\u{00FF}';
/// 通用标点、字母式符号、数字形式、箭头、数学、技术符号、带圈字母数字、框线、方块、
/// 几何形状、杂项符号、装饰符号、补充箭头等区块。
const SYMBOL_BLOCKS: RangeInclusive<char> = '\u{2000}'..='\u{2BFF}';
/// 方块元素：表外的一律当实心块。
const BLOCK_ELEMENTS: RangeInclusive<char> = '\u{2580}'..='\u{259F}';
const BLOCK_FALLBACK: char = '#';
/// 几何形状：表外的一律当实心记号。
const GEOMETRIC_SHAPES: RangeInclusive<char> = '\u{25A0}'..='\u{25FF}';
const GEOMETRIC_FALLBACK: char = '*';
/// 带圈 ①、带括号 ⑴、带点 ⒈ 三组数字的起点；每组前 9 个折成 1–9。
const ENCLOSED_DIGIT_STARTS: [char; 3] = ['\u{2460}', '\u{2474}', '\u{2488}'];
const ENCLOSED_DIGITS: u32 = 9;
const DECIMAL: u32 = 10;
/// 符号区块里表外、也没有合适对应的字符。
const UNKNOWN: char = '?';

/// 把整帧里的歧义宽度符号换成 ASCII。只看单字符的格子；宽字符的续格、组合字符不动。
/// `keep` 为真的格不动（二维码的半块，见 `qr::is_code_cell`：折成 `#` 就扫不出来了）。
pub fn fold(buf: &mut Buffer, keep: impl Fn(&Cell) -> bool) {
    for cell in &mut buf.content {
        if keep(cell) {
            continue;
        }
        if let Some(ascii) = single_char(cell.symbol()).and_then(ascii_for) {
            cell.set_char(ascii);
        }
    }
}

fn single_char(symbol: &str) -> Option<char> {
    let mut chars = symbol.chars();
    match (chars.next(), chars.next()) {
        (Some(c), None) => Some(c),
        _ => None,
    }
}

/// 一格的字符该换成哪个 ASCII；`None` 表示保持原样。兼容显示（`legacy_cells`）也用它。
pub(super) fn ascii_for(c: char) -> Option<char> {
    if c.is_ascii() || c.width() != Some(1) {
        return None;
    }
    if let Some(ascii) = grouped(c) {
        return Some(ascii);
    }
    if BOX_DRAWING.contains(&c) {
        return Some(box_ascii(c));
    }
    // 下面只处理歧义宽度：在东亚环境下按两格画、我们按一格排的字符。
    if c.width_cjk() != Some(2) {
        return None;
    }
    if let Some(digit) = enclosed_digit(c) {
        return Some(digit);
    }
    if BLOCK_ELEMENTS.contains(&c) {
        return Some(BLOCK_FALLBACK);
    }
    if GEOMETRIC_SHAPES.contains(&c) {
        return Some(GEOMETRIC_FALLBACK);
    }
    let symbol = SYMBOL_BLOCKS.contains(&c) || (LATIN1.contains(&c) && !c.is_alphabetic());
    symbol.then_some(UNKNOWN)
}

fn grouped(c: char) -> Option<char> {
    GROUPS
        .iter()
        .find(|(_, from)| from.contains(c))
        .map(|(ascii, _)| *ascii)
}

fn box_ascii(c: char) -> char {
    if BOX_HORIZONTAL.contains(c) {
        return BOX_H;
    }
    if BOX_VERTICAL.contains(c) {
        return BOX_V;
    }
    BOX_DIAGONAL
        .iter()
        .find(|(from, _)| *from == c)
        .map_or(BOX_JOINT, |(_, ascii)| *ascii)
}

fn enclosed_digit(c: char) -> Option<char> {
    ENCLOSED_DIGIT_STARTS.iter().find_map(|start| {
        let offset = u32::from(c).checked_sub(u32::from(*start))?;
        if offset < ENCLOSED_DIGITS {
            char::from_digit(offset + 1, DECIMAL)
        } else {
            None
        }
    })
}

#[cfg(test)]
#[path = "ascii_fold_tests.rs"]
mod tests;
