//! OSC 8 超链接（ratatui 0.30 画不了）：一帧画完以后，把链接所在的那几段格子带着 OSC 8
//! 按原样式重写一遍，光标位置前后保存、恢复。纯文本照样在屏幕上，复制、看不懂 OSC 8 的终端都不受影响；
//! 老式控制台（兼容显示）不写，免得把序列当字画出来（调用方判断）。

use std::fmt;
use std::io::{self, Write};

use crossterm::cursor::{MoveTo, RestorePosition, SavePosition};
use crossterm::style::{Attribute, ResetColor, SetAttribute, SetStyle};
use crossterm::Command;
use ratatui::backend::IntoCrossterm;
use ratatui::style::Style;

/// 屏幕上一段带链接的文字（一行里连续的格子）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Link {
    pub x: u16,
    pub y: u16,
    /// 这一段显示的文字（就是画在这里的那几格）。
    pub text: String,
    pub url: String,
    /// 画这段文字时格子的样式（从画好的缓冲区里取）。
    pub style: Style,
}

/// 去掉控制字符：ESC、BEL 会提前结束序列，等于往终端里塞命令。
fn clean(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).collect()
}

/// `text` 包上指向 `url` 的 OSC 8（ST 结尾）。
pub fn wrap(url: &str, text: &str) -> String {
    format!("\x1b]8;;{}\x1b\\{}\x1b]8;;\x1b\\", clean(url), clean(text))
}

/// 要写的整段序列（没有链接时为空）。直接拼 ANSI：只在非兼容显示（支持 VT）时写，
/// 不走 Windows 控制台 API 的分支。
fn sequence(links: &[Link]) -> Result<String, fmt::Error> {
    let mut out = String::new();
    if links.is_empty() {
        return Ok(out);
    }
    SavePosition.write_ansi(&mut out)?;
    for link in links {
        MoveTo(link.x, link.y).write_ansi(&mut out)?;
        SetStyle(link.style.into_crossterm()).write_ansi(&mut out)?;
        out.push_str(&wrap(&link.url, &link.text));
        ResetColor.write_ansi(&mut out)?;
        SetAttribute(Attribute::Reset).write_ansi(&mut out)?;
    }
    RestorePosition.write_ansi(&mut out)?;
    Ok(out)
}

/// 把这些链接写到终端上（不改 ratatui 记着的画面：文字和样式同原来一样）。
pub fn write<W: Write>(out: &mut W, links: &[Link]) -> io::Result<()> {
    let text = sequence(links).map_err(io::Error::other)?;
    if text.is_empty() {
        return Ok(());
    }
    out.write_all(text.as_bytes())?;
    out.flush()
}

#[cfg(test)]
#[path = "hyperlink_tests.rs"]
mod tests;
