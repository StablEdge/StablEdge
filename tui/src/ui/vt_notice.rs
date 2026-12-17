//! Linux 纯文字控制台的字体画不了界面语言、本会话改用英文时（`i18n::display`），界面顶部
//! 的英文提示：这个语言在本控制台显示不了；可以从图形终端 SSH 进来，或在帧缓冲终端
//! （fbterm、kmscon）里运行；界面语言跟随本产品的语言设置（终端版没有另外的语言参数）。
//! 对话屏放在状态栏下面（`chat` 让出行数），其他屏压在最上面。没有降级时什么都不画、不占行。
//!
//! 界面语言没降级、但正文或标题里的中文等宽字符画成了 `?` 时（`ui::vt_cells`），对话里给一次同样
//! 的说法（[`wide_text_notice`]，每个进程一次）。
//!
//! 提示句不进 i18n，写成具名英文常量：它只在「字体画不了当前语言」时出现，这时只有 ASCII
//! 一定画得出来，译文永远用不上，进语言包只会多出 14 份没人看得到的译文。

use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Clear, Paragraph};
use ratatui::Frame;

use crate::i18n::display::fell_back_from;
use crate::text::{truncate, wrap_plain};
use crate::theme::{Theme, Tone};

/// 提示句（只用 ASCII；理由见模块注释）。[`LOCALE_SLOT`] 换成显示不了的语种标签，
/// [`BRAND_SLOT`] 换成 [`BRAND`]。
const NOTICE_TEMPLATE: &str =
    "{locale} can't be shown with this console's font, so English is used. \
    To use {locale}, SSH in from a graphical terminal or run in a framebuffer terminal \
    (e.g. fbterm, kmscon). The language follows the {brand} language setting.";
const LOCALE_SLOT: &str = "{locale}";
const BRAND_SLOT: &str = "{brand}";
/// 产品名按形态取（`flavor::PRODUCT_NAME`），和 `status.rs` / `welcome.rs` 的字标同一来源。
const BRAND: &str = crate::flavor::PRODUCT_NAME;
/// 宽字符画成 `?` 时的一次性说明（只用 ASCII，理由同上）。
const WIDE_TEXT_NOTICE: &str =
    "Chinese and other wide characters can't be shown with this console's font and appear as ?. \
    To see them, SSH in from a graphical terminal or run in a framebuffer terminal \
    (e.g. fbterm, kmscon).";
/// 最多占几行；再长就截断。
const MAX_ROWS: usize = 3;
/// 左右各留一格。
const INDENT: &str = " ";

/// 提示的几行；没有降级时为空。
pub fn lines(theme: &Theme, width: u16) -> Vec<Line<'static>> {
    match fell_back_from() {
        Some(locale) => notice_lines(theme, locale, width),
        None => Vec::new(),
    }
}

/// `locale` 显示不了时的提示，折到 `width` 列、最多 [`MAX_ROWS`] 行。
fn notice_lines(theme: &Theme, locale: &str, width: u16) -> Vec<Line<'static>> {
    let text = NOTICE_TEMPLATE
        .replace(LOCALE_SLOT, locale)
        .replace(BRAND_SLOT, BRAND);
    let w = usize::from(width).saturating_sub(INDENT.len() * 2).max(1);
    let mut rows = wrap_plain(&text, w);
    if rows.len() > MAX_ROWS {
        let rest = rows.split_off(MAX_ROWS - 1).join(" ");
        rows.push(truncate(&rest, w));
    }
    let style = theme.fg(Tone::Warning);
    rows.into_iter()
        .map(|row| Line::from(Span::styled(format!("{INDENT}{row}"), style)))
        .collect()
}

/// 本进程第一次把宽字符画成 `?` 之后，只给一次说明；界面语言已经降级（顶部提示里说过了）时不再给。
pub fn wide_text_notice() -> Option<&'static str> {
    let seen = super::vt_cells::take_wide_seen();
    (seen && fell_back_from().is_none()).then_some(WIDE_TEXT_NOTICE)
}

/// 不在对话屏时（启动屏、登录、旧版说明页）：压在 `area` 最上面几行。
pub fn overlay_top(frame: &mut Frame, theme: &Theme, area: Rect) {
    let lines = lines(theme, area.width);
    if lines.is_empty() {
        return;
    }
    let h = u16::try_from(lines.len())
        .unwrap_or(u16::MAX)
        .min(area.height);
    let rect = Rect::new(area.x, area.y, area.width, h);
    frame.render_widget(Clear, rect);
    frame.render_widget(Paragraph::new(lines), rect);
}

#[cfg(test)]
#[path = "vt_notice_tests.rs"]
mod tests;
