//! 实测一个字形在这个控制台里画几列：老控制台配中文代码页时，同一个歧义宽度字符换个字体
//! 就可能从一列变两列，查表猜不准（二维码半块 ▄，见 `ui::qr`）。
//!
//! 做法：光标挪到左上角写一次这个字，再读光标列。Windows 上读光标走控制台接口
//! （crossterm 的 `cursor::position`），不经输入流、不用等应答，和读键盘的线程不抢。
//! 别的平台读光标要发查询再从输入里等应答，会和读键盘的线程抢，这里不测，返回「测不出」。
//! 写上去的那一格由调用方随后整屏重画盖掉。

use super::Term;

/// `glyph` 画了几列；测不出 `None`。
#[cfg(windows)]
pub fn width(term: &mut Term, glyph: &str) -> Option<u16> {
    use crossterm::{cursor, queue, style::Print};
    use std::io::Write;

    let out = term.backend_mut();
    queue!(out, cursor::MoveTo(0, 0), Print(glyph)).ok()?;
    out.flush().ok()?;
    let (x, y) = cursor::position().ok()?;
    (y == 0).then_some(x)
}

#[cfg(not(windows))]
pub fn width(_term: &mut Term, _glyph: &str) -> Option<u16> {
    None
}
