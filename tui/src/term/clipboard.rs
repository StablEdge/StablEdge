//! OSC 52：请终端把一段文字放进剪贴板。剪贴板在终端程序所在的电脑上，SSH 进来时就是用户
//! 手边那台。终端不支持时什么也不会发生，也不会回报，所以提示里只说「已发给终端」。
//! 内核 VT 和老式控制台都不认这个序列，调用方先看 `App::osc_ok`。

use std::io::{self, Write};

/// 标准 base64 字母表（OSC 52 的载荷要求用它，带 `=` 填充）。
const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const PAD: char = '=';
/// 写进哪个剪贴板：`c` 是系统剪贴板（clipboard）。
const TARGET: &str = "c";

/// 标准 base64 编码（带填充）。
fn encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = u32::from(b[0]) << 16 | u32::from(b[1]) << 8 | u32::from(b[2]);
        for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            if i <= chunk.len() {
                out.push(char::from(ALPHABET[(n >> shift & 0x3f) as usize]));
            } else {
                out.push(PAD);
            }
        }
    }
    out
}

/// 整段序列（ST 结尾）。文字整体编码，里面的控制字符不会提前结束序列。
fn sequence(text: &str) -> String {
    format!("\x1b]52;{TARGET};{}\x1b\\", encode(text.as_bytes()))
}

/// 发给终端。
pub fn copy<W: Write>(out: &mut W, text: &str) -> io::Result<()> {
    out.write_all(sequence(text).as_bytes())?;
    out.flush()
}

#[cfg(test)]
#[path = "clipboard_tests.rs"]
mod tests;
