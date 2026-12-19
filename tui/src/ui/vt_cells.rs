//! Linux 纯文字控制台（console 符号档，见 `term::vt`）出帧前逐格按字体覆盖换字
//! （`ui::draw` 的最后一步）。
//!
//! 每格：字体有 → 原样；替代表（`theme::substitutes`）里有 → 第一个字体有的候选；通用折法
//! （`ascii_fold`）有 → 那个 ASCII；都没有 → `?`。宽字符（中文等，宿主和模型送来的正文里会有）
//! 字体没有时换成 `?`。连着的一串这样的宽字符把 `?` 挤在前面、空格补在末尾（「手机配对」
//! 画成 `????` 加 4 个空格，不是 `? ? ? ? `），整串占的格数不变，排版和光标都不变。
//! 带组合记号的格子只留基本字符（内核控制台不做组合排版）。
//!
//! 第一次换掉宽字符时记一笔（[`take_wide_seen`]），由主循环在对话里给一次说明（`ui::vt_notice`）。

use std::sync::atomic::{AtomicU8, Ordering};

use ratatui::buffer::{Buffer, Cell};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

use super::ascii_fold::ascii_for;
use super::legacy_cells::pad;
use crate::term::vt::FontCoverage;
use crate::theme::substitutes::substitute;

/// 字体没有、也没有合适替代的字符。
const PLACEHOLDER: char = '?';
const BLANK: char = ' ';
/// [`WIDE_SEEN`] 的三种状态。
const WIDE_NONE: u8 = 0;
const WIDE_PENDING: u8 = 1;
const WIDE_REPORTED: u8 = 2;
/// 本进程有没有换掉过宽字符、说明给过没有。
static WIDE_SEEN: AtomicU8 = AtomicU8::new(WIDE_NONE);

/// 整帧逐格检查。
pub fn fit(buf: &mut Buffer, font: &FontCoverage) {
    let w = usize::from(buf.area.width);
    if w == 0 {
        return;
    }
    let mut wide = false;
    for row in buf.content.chunks_mut(w) {
        wide |= fit_row(row, font);
    }
    if wide {
        let _ = WIDE_SEEN.compare_exchange(
            WIDE_NONE,
            WIDE_PENDING,
            Ordering::Relaxed,
            Ordering::Relaxed,
        );
    }
}

/// 第一次换掉宽字符之后，只有一次返回真。
pub fn take_wide_seen() -> bool {
    take(&WIDE_SEEN)
}

fn take(state: &AtomicU8) -> bool {
    state
        .compare_exchange(
            WIDE_PENDING,
            WIDE_REPORTED,
            Ordering::Relaxed,
            Ordering::Relaxed,
        )
        .is_ok()
}

/// 一行；返回有没有换掉宽字符。
fn fit_row(row: &mut [Cell], font: &FontCoverage) -> bool {
    let mut x = 0;
    let mut wide = false;
    // 正在攒的一串画不了的宽字符：起始格、字符数、共占几格。
    let mut run = (0, 0, 0);
    while x < row.len() {
        // 排版给这一格（连同被它占住的格）留的格数，同 ratatui 的算法。
        let slot = row[x].symbol().width().max(1);
        let replaced = replacement(row[x].symbol(), font);
        if replaced == Some(PLACEHOLDER) && slot > 1 {
            wide = true;
            if run.1 == 0 {
                run.0 = x;
            }
            run.1 += 1;
            run.2 += slot;
        } else {
            pack(row, &mut run);
        }
        if let Some(ch) = replaced {
            row[x].set_char(ch);
            let used = ch.width().unwrap_or(1).max(1);
            pad(row, x, used, slot);
        }
        x += slot;
    }
    pack(row, &mut run);
    wide
}

/// 挤紧一串：前面每个字符一个 `?`，剩下的格补空格；样式不动。挤完清空 `run`。
fn pack(row: &mut [Cell], run: &mut (usize, usize, usize)) {
    let (start, chars, cells) = std::mem::take(run);
    for (i, cell) in row.iter_mut().skip(start).take(cells).enumerate() {
        cell.set_char(if i < chars { PLACEHOLDER } else { BLANK });
    }
}

/// 这一格要换成什么；`None` 保持原样。
pub fn replacement(symbol: &str, font: &FontCoverage) -> Option<char> {
    let mut chars = symbol.chars();
    let first = chars.next()?;
    let combined = chars.next().is_some();
    if font.covers(first) {
        return combined.then_some(first);
    }
    Some(cell_char(first, font))
}

/// 字体里没有的字符换成什么（结果一定能画）。
pub fn cell_char(c: char, font: &FontCoverage) -> char {
    substitute(c, |candidate| font.covers(candidate))
        .or_else(|| ascii_for(c))
        .unwrap_or(PLACEHOLDER)
}

#[cfg(test)]
#[path = "vt_cells_tests.rs"]
mod tests;
