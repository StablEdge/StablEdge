//! 旧版图形版在跑时的说明页（见 `host_probe`）：为什么连不上、怎么办，按任意键退出。
//! 不闪退，也不自己起宿主（起了会被单实例插件结束进程）。
//! 「旧」指旧图形版；老式控制台的兼容显示在 `legacy_cells`，和这里无关。语言键沿用 `legacyHost.*`。

use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui::Frame;

use super::{centered, status};
use crate::app::App;
use crate::host_probe::{old_gui_summary, MIN_SHARED_HOST_VERSION, VERSION_PARAM};
use crate::i18n::{t, tf};
use crate::text::{width, wrap_line};
use crate::theme::{Theme, Tone};

/// 说明卡最宽多少列。
const CARD_W: u16 = 76;
/// 框线两格 + 左右各留一格。
const CARD_CHROME: u16 = 4;
const LEFT_PAD: &str = " ";
const OPTION_QUIT: &str = "  1. ";
const OPTION_UPGRADE: &str = "  2. ";
const KEY_STATUS: &str = "tui:legacyHost.status";
const KEY_TITLE: &str = "tui:legacyHost.title";
const KEY_WHY: &str = "tui:legacyHost.why";
const KEY_HOW_TO: &str = "tui:legacyHost.howTo";
const KEY_OPTION_QUIT: &str = "tui:legacyHost.optionQuit";
const KEY_OPTION_UPGRADE: &str = "tui:legacyHost.optionUpgrade";
const KEY_JUST_STARTED: &str = "tui:legacyHost.justStarted";
const KEY_PRESS_ANY_KEY: &str = "tui:legacyHost.pressAnyKey";

pub fn draw(frame: &mut Frame, app: &App) {
    let theme = app.theme;
    let area = frame.area();
    let state = Span::styled(
        format!("{} {}", theme.glyphs().warn, t(KEY_STATUS)),
        theme.bold(Tone::Warning),
    );
    status::startup_bar(frame, app, Rect::new(0, 0, area.width, 1), vec![state]);
    let card_w = CARD_W.min(area.width.saturating_sub(2));
    let lines = body(&theme, usize::from(card_w.saturating_sub(CARD_CHROME)));
    let card_h = u16::try_from(lines.len())
        .unwrap_or(u16::MAX)
        .saturating_add(2);
    let below_bar = Rect::new(0, 1, area.width, area.height.saturating_sub(1));
    let block = theme
        .bordered(Tone::Warning)
        .title(Span::styled(
            format!(" {} ", t(KEY_TITLE)),
            theme.bold(Tone::Warning),
        ))
        .title_bottom(Span::styled(
            format!(" {} ", t(KEY_PRESS_ANY_KEY)),
            theme.bold(Tone::Muted),
        ));
    frame.render_widget(
        Paragraph::new(lines).block(block),
        centered(below_bar, card_w, card_h),
    );
}

/// 卡片正文：检测到什么、为什么、两个办法、刚打开新版时怎么办。
fn body(theme: &Theme, w: usize) -> Vec<Line<'static>> {
    let version = [(VERSION_PARAM, MIN_SHARED_HOST_VERSION)];
    let strong = theme.fg(Tone::Strong);
    let mut out = Vec::new();
    paragraph(
        &mut out,
        "",
        &old_gui_summary(),
        theme.bold(Tone::Strong),
        w,
    );
    out.push(Line::default());
    paragraph(&mut out, "", &t(KEY_WHY), theme.fg(Tone::Muted), w);
    out.push(Line::default());
    paragraph(&mut out, "", &t(KEY_HOW_TO), strong, w);
    paragraph(&mut out, OPTION_QUIT, &t(KEY_OPTION_QUIT), strong, w);
    let upgrade = tf(KEY_OPTION_UPGRADE, &version);
    paragraph(&mut out, OPTION_UPGRADE, &upgrade, strong, w);
    out.push(Line::default());
    paragraph(
        &mut out,
        "",
        &t(KEY_JUST_STARTED),
        theme.fg(Tone::Subtle),
        w,
    );
    out
}

/// 一段话按宽度折行：`bullet` 只放在第一行前，续行缩进到和正文对齐。`w` 是正文能用的宽度
/// （不含左边距），整行连左边距最多 `w + 1` 格，右边留一格空。
fn paragraph(out: &mut Vec<Line<'static>>, bullet: &str, text: &str, style: Style, w: usize) {
    let lead = format!("{LEFT_PAD}{bullet}");
    let rest = " ".repeat(width(&lead));
    let first = vec![Span::styled(lead, style)];
    let body = [Span::styled(text.to_owned(), style)];
    out.extend(wrap_line(
        first,
        vec![Span::raw(rest)],
        &body,
        w + width(LEFT_PAD),
    ));
}

#[cfg(test)]
#[path = "old_gui_tests.rs"]
mod tests;
