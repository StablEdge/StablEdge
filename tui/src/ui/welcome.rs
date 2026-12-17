//! 对话流最上面的欢迎横幅（用户 11-25 17:2x 选定 B 版，示意图 `.scratch-review/tui/banner-v2/`）：
//! 居中的像素整字标（燕子 + Stabl_Edge，与启动屏同一份位图）、一道品牌蓝细线、一行标语。
//! 它是对话流的第一块内容，随对话往上滚走，不常驻占行。
//!
//! 只放品牌，不放别处已有的信息（用户要求查重）：版本在 /help 和启动页状态栏，账号与工作区在
//! 顶栏，快捷键在 /help 和输入框下的提示行。画不了像素（非 Full 符号集、单色）或正文太窄时
//! 退成一行文字。

use ratatui::text::{Line, Span};

use super::pixel;
use crate::app::App;
use crate::flavor::TAGLINE_KEY;
use crate::text::{truncate, width};
use crate::theme::logo::{self, BIG_W};
use crate::theme::{Theme, Tone};

/// 正文比这窄就退成一行：整字标 59 列，两边至少各留 1 列再加 1 列余量。
pub(super) const MIN_W: usize = BIG_W as usize + 3;
/// 产品名和标语（语言键 [`TAGLINE_KEY`]）按编译期形态取（Me 是 StablEdge Me 和 Me 的标语）。
const BRAND: &str = crate::flavor::PRODUCT_NAME;

/// 横幅的几行（含末尾一个空行，和下面的对话隔开）。`w` 是对话流正文宽度。
pub fn lines(app: &App, w: usize) -> Vec<Line<'static>> {
    let theme = app.theme;
    let tagline = t!(TAGLINE_KEY);
    let mut out = if theme.pixels() && w >= MIN_W {
        centered(
            &theme,
            &pixel::rows(&logo::still(false), &theme),
            &tagline,
            w,
        )
    } else {
        vec![one_line(&theme, &tagline, w)]
    };
    out.push(Line::default());
    out
}

/// 左边补多少空格才能让 `inner` 宽的内容在 `w` 里居中。
fn left_pad(inner: usize, w: usize) -> usize {
    w.saturating_sub(inner) / 2
}

/// 空一行、整字标、细线（与字标同宽）、标语，都居中。
fn centered(
    theme: &Theme,
    logo: &[Vec<Span<'static>>],
    tagline: &str,
    w: usize,
) -> Vec<Line<'static>> {
    let logo_w = usize::from(BIG_W);
    let pad = " ".repeat(left_pad(logo_w, w));
    let mut out = vec![Line::default()];
    for cells in logo {
        let mut line = vec![Span::raw(pad.clone())];
        line.extend(cells.iter().cloned());
        out.push(Line::from(line));
    }
    out.push(Line::from(vec![
        Span::raw(pad),
        Span::styled(theme.glyphs().hline.repeat(logo_w), theme.fg(Tone::Accent)),
    ]));
    let tagline = truncate(tagline, w);
    out.push(Line::from(vec![
        Span::raw(" ".repeat(left_pad(width(&tagline), w))),
        Span::styled(tagline, theme.fg(Tone::Muted)),
    ]));
    out
}

/// 窄窗口 / 画不了像素：`✦ StablEdge  信息与你无限`，放不下时从后往前截。
fn one_line(theme: &Theme, tagline: &str, w: usize) -> Line<'static> {
    let g = theme.glyphs();
    let spans = vec![
        Span::styled(format!("{} ", g.assistant), theme.fg(Tone::LogoCursor)),
        Span::styled(BRAND, theme.bold(Tone::Strong)),
        Span::raw("  "),
        Span::styled(tagline.to_owned(), theme.fg(Tone::Muted)),
    ];
    let mut left = w;
    let mut out = Vec::new();
    for span in spans {
        if left == 0 {
            break;
        }
        let text = truncate(&span.content, left);
        left = left.saturating_sub(width(&text));
        out.push(Span::styled(text, span.style));
    }
    Line::from(out)
}

#[cfg(test)]
#[path = "welcome_tests.rs"]
mod tests;
