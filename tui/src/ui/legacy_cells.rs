//! 出帧前按格检查宽字符（`ui::draw` 的最后几步）。
//!
//! - [`split_wide`]（所有模式）：宽字符的后半格被后画的浮层、徽标盖住时，把这个宽字符换成空格。
//!   否则差量输出会跳过它的后半格，终端里宽字符压住浮层的边框；在 conhost 里还会留下半个字。
//! - [`fit`]（兼容显示）：保守宽度。conhost 在东亚代码页下把歧义宽度字符画成两格，emoji、
//!   私用区字符（图标字体）宽度更说不准；这些字符一律按两格算（[`conservative_width`]），
//!   放不进排版给它的格数时换成 ASCII，保证一行的总宽度不超过终端宽度，conhost 不会
//!   自动换行把布局冲乱。一格对一格地换，排版和光标位置都不变。

use std::ops::RangeInclusive;

use ratatui::buffer::{Buffer, Cell};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

use super::ascii_fold::ascii_for;

const BLANK: &str = " ";
const BLANK_CHAR: char = ' ';
/// emoji、私用区字符这类画不准的字符换成它。
const PLACEHOLDER: char = '?';
/// 保守宽度下「宽」字符占的格数。
const WIDE: usize = 2;
/// 零宽连接符：连起来的 emoji 序列。
const ZWJ: char = '\u{200D}';
/// 变体选择符 16：前一个字符按 emoji 样式画（通常两格）。
const EMOJI_PRESENTATION: char = '\u{FE0F}';
/// emoji 所在的区块：麻将牌、扑克、带圈字母补充、国旗、表情、交通、补充符号与象形文字等。
const EMOJI_SUPPLEMENT: RangeInclusive<char> = '\u{1F000}'..='\u{1FAFF}';
/// 杂项符号和装饰符号（☀ ☕ ✅ ❤ 等）。
const EMOJI_MISC: RangeInclusive<char> = '\u{2600}'..='\u{27BF}';
/// 杂项技术符号里的 ⌚ ⌛ ⏩ ⏰ 等。
const EMOJI_TECHNICAL: RangeInclusive<char> = '\u{231A}'..='\u{23FF}';
/// 杂项符号与箭头里的 ⬛ ⭐ ⭕ 等。
const EMOJI_ARROWS: RangeInclusive<char> = '\u{2B00}'..='\u{2BFF}';
/// 私用区：基本多文种平面一段，加上第 15、16 平面。
const PRIVATE_USE: [RangeInclusive<char>; 3] = [
    '\u{E000}'..='\u{F8FF}',
    '\u{F0000}'..='\u{FFFFD}',
    '\u{100000}'..='\u{10FFFD}',
];

/// 中文代码页下 conhost 画成两格、但 `width_cjk` 算一格的字母区块：希腊及科普特、西里尔。
/// unicode-width 0.2（锁定 0.2.2）的 `width_cjk` 只把歧义宽度里「不是字母、也不是修饰符号」的字符算两格
/// （见它文档的 Rules for determining width），α、Д 这类歧义宽度字母因此得 1；conhost 不管字母与否，
/// 按代码页里的双字节字符画两格（`docs/tui/老式控制台兼容显示.md`）。所以这两段明列出来。
/// 区块里的组合符号（西里尔 U+0483–U+0489）`width_cjk` 是 0，仍按 0 格。
const WIDE_IN_CJK_LETTERS: [RangeInclusive<char>; 2] =
    ['\u{0370}'..='\u{03FF}', '\u{0400}'..='\u{04FF}'];

pub fn is_emoji(ch: char) -> bool {
    [
        &EMOJI_SUPPLEMENT,
        &EMOJI_MISC,
        &EMOJI_TECHNICAL,
        &EMOJI_ARROWS,
    ]
    .iter()
    .any(|range| range.contains(&ch))
}

pub fn is_private_use(ch: char) -> bool {
    PRIVATE_USE.iter().any(|range| range.contains(&ch))
}

/// 保守宽度：东亚歧义宽度字符按 2 格；emoji、私用区字符按 2 格；希腊、西里尔字母按 2 格
/// （[`WIDE_IN_CJK_LETTERS`]，不能只靠 `width_cjk`）；其余同 unicode-width 的 `width_cjk`
/// （中文、全角标点 2 格，ASCII 1 格，组合符号和控制字符 0 格）。
pub fn conservative_width(ch: char) -> usize {
    if is_emoji(ch) || is_private_use(ch) {
        return WIDE;
    }
    let cjk = ch.width_cjk().unwrap_or(0);
    if cjk == 1 && WIDE_IN_CJK_LETTERS.iter().any(|range| range.contains(&ch)) {
        return WIDE;
    }
    cjk
}

/// 排版给这一格（连同后面被它占住的格）留了几格：和 ratatui 的算法一致。
fn slot_width(cell: &Cell) -> usize {
    cell.symbol().width().max(1)
}

/// 宽字符的后半格被别的东西盖住了：把宽字符换成空格，让盖上去的内容露出来。
pub fn split_wide(buf: &mut Buffer) {
    let w = usize::from(buf.area.width);
    if w == 0 {
        return;
    }
    for row in buf.content.chunks_mut(w) {
        let mut x = 0;
        while x < row.len() {
            let slot = slot_width(&row[x]);
            let covered =
                (1..slot).any(|k| !matches!(row.get(x + k), Some(c) if c.symbol() == BLANK));
            if slot > 1 && covered {
                row[x].set_char(BLANK_CHAR);
                x += 1;
                continue;
            }
            x += slot;
        }
    }
}

/// 兼容显示：每格按保守宽度检查，放不下的换成 ASCII；最后空出右下角一格。
/// `wide_ambiguous` 为假（非东亚代码页）时歧义宽度字符只占一格，保留原样。
/// `keep` 为真的格不动（实测过宽度的二维码半块，见 `qr::is_code_cell`）。
pub fn fit(buf: &mut Buffer, wide_ambiguous: bool, keep: impl Fn(&Cell) -> bool) {
    let w = usize::from(buf.area.width);
    if w == 0 {
        return;
    }
    for row in buf.content.chunks_mut(w) {
        fit_row(row, wide_ambiguous, &keep);
    }
    guard_bottom_right(buf);
}

fn fit_row(row: &mut [Cell], wide_ambiguous: bool, keep: &impl Fn(&Cell) -> bool) {
    let mut x = 0;
    while x < row.len() {
        let slot = slot_width(&row[x]);
        if keep(&row[x]) {
            x += slot;
            continue;
        }
        if let Some(ch) = replacement(row[x].symbol(), slot, wide_ambiguous) {
            row[x].set_char(ch);
            let used = ch.width().unwrap_or(1).max(1);
            pad(row, x, used, slot);
        }
        x += slot;
    }
}

/// 这一格要换成什么；`None` 保持原样。
fn replacement(symbol: &str, slot: usize, wide_ambiguous: bool) -> Option<char> {
    if symbol.is_ascii() {
        return None;
    }
    let mut chars = symbol.chars();
    let first = chars.next()?;
    let combined = chars.next().is_some();
    if is_emoji(first)
        || is_private_use(first)
        || symbol.contains(ZWJ)
        || symbol.contains(EMOJI_PRESENTATION)
    {
        return Some(PLACEHOLDER);
    }
    if wide_ambiguous && conservative_width(first) > slot {
        return Some(ascii_for(first).unwrap_or(PLACEHOLDER));
    }
    // 组合符号（声调、变体选择符等）conhost 可能单独占一格：只留基本字符。
    combined.then_some(first)
}

/// 换上去的字比原来窄：`[x + used, x + slot)` 补同样式的空格（原来是被宽字符占住的格）。
/// Linux 纯文字控制台的逐格替换（`vt_cells`）也用。
pub(super) fn pad(row: &mut [Cell], x: usize, used: usize, slot: usize) {
    let style = row[x].style();
    for cell in row.iter_mut().take(x + slot).skip(x + used) {
        cell.reset();
        cell.set_char(BLANK_CHAR).set_style(style);
    }
}

/// 没开虚拟终端的老控制台往右下角最后一格写字会让整屏上滚一行：这一格（以及压在它上面的
/// 宽字符）留空，整屏重画时不输出。
fn guard_bottom_right(buf: &mut Buffer) {
    let n = buf.content.len();
    let Some(last) = buf.content.last_mut() else {
        return;
    };
    last.reset();
    if n >= WIDE && slot_width(&buf.content[n - WIDE]) > 1 {
        buf.content[n - WIDE].reset();
    }
}

#[cfg(test)]
#[path = "legacy_cells_tests.rs"]
mod tests;
