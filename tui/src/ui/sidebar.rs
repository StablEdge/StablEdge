//! 右侧对话栏（宽终端常驻，状态在 `app/sidebar.rs`）：上面是当前对话（标题、工作区），
//! 下面是对话列表。列表就是 `app.listed`（`/use 序号` 用的那份），序号从 1 开始，和 `/use` 对得上。
//! 在跑的对话序号前转圈（和主区同一个 [`spinner`]，动效关掉时是静态圆点），未读放一个静态标记。

use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Clear, Paragraph};
use ratatui::Frame;

use super::chat::WIDE_BODY;
use super::{fill, rule, spans_width, spinner};
use crate::app::{sidebar_visible, App};
use crate::i18n::t;
use crate::text::{one_line, truncate};
use crate::theme::{Glyphs, Theme, Tone};

/// 正文、卡片都从第 1 列开始（`chat::draw`）。
const BODY_X: u16 = 1;
/// 正文和侧栏之间空几列。
const GAP: u16 = 1;
/// 侧栏右边留几列。
const RIGHT_MARGIN: u16 = 1;
/// 侧栏左边的竖线加一格空白。
const EDGE_W: u16 = 2;
/// 侧栏比这窄就不画（阈值以上不会出现；防将来改阈值时画成一条缝）。
const MIN_W: u16 = 12;
/// 工作区那一行比标题多缩进几格（对齐到标记后面）。
const WORKSPACE_INDENT: &str = "  ";

const KEY_CURRENT: &str = "tui:sidebar.current";
const KEY_NEW: &str = "tui:sidebar.newThread";
const KEY_LIST: &str = "tui:sidebar.list";
const KEY_EMPTY: &str = "tui:sidebar.empty";
const KEY_MORE: &str = "tui:sidebar.more";
const KEY_UNTITLED: &str = "tui:sidebar.untitled";

/// 侧栏画在哪：开着、窗口够宽（[`sidebar_visible`]）时占正文右边的空白，
/// 从 `1 + WIDE_BODY + 1` 列到右边留一列为止，纵向和对话区 `body` 一样。
pub fn sidebar_rect(area_width: u16, body: Rect, on: bool) -> Option<Rect> {
    if !sidebar_visible(area_width, on) || body.height == 0 {
        return None;
    }
    let x = BODY_X + WIDE_BODY + GAP;
    let w = area_width.saturating_sub(x + RIGHT_MARGIN);
    if w < MIN_W {
        return None;
    }
    Some(Rect::new(x, body.y, w, body.height))
}

/// 序号前的标记。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Marker {
    /// 在跑：转圈（动效关掉时静态圆点）。
    Running,
    /// 有没看过的新消息。
    Unread,
    Plain,
}

/// 在跑和未读同时成立时只显示在跑。
pub fn marker(running: bool, unread: bool) -> Marker {
    if running {
        Marker::Running
    } else if unread {
        Marker::Unread
    } else {
        Marker::Plain
    }
}

/// 未读用圆点；字形档的转圈帧里正好也有它（basic 的 `-`）且在转时换成静态圆点，免得看混。
pub fn unread_glyph(glyphs: &Glyphs, motion: bool) -> &'static str {
    if motion && glyphs.spinner.contains(&glyphs.bullet) {
        glyphs.dot
    } else {
        glyphs.bullet
    }
}

/// 标题压成一行、按显示宽度截断（CJK 算 2 列，末尾省略号）；空标题用 `placeholder`。
pub fn fit_title(title: &str, placeholder: &str, max: usize) -> String {
    let title = if title.trim().is_empty() {
        placeholder
    } else {
        title
    };
    one_line(title, max)
}

/// 列表区有 `room` 行、共 `total` 条：返回画几条、最后一行「还有 N 条」的 N（0 表示放得下、不写）。
pub fn fit_rows(total: usize, room: usize) -> (usize, usize) {
    if total <= room {
        (total, 0)
    } else if room == 0 {
        (0, total)
    } else {
        (room - 1, total - (room - 1))
    }
}

/// `app.listed` 第 `index` 条（从 0 数）显示的序号：和 `/use 序号` 一样从 1 开始。
pub fn ordinal(index: usize) -> usize {
    index + 1
}

pub fn draw(frame: &mut Frame, app: &App, rect: Rect) {
    let theme = app.theme;
    frame.render_widget(Clear, rect);
    let edge: Vec<Line<'static>> = (0..rect.height)
        .map(|_| {
            Line::from(Span::styled(
                theme.glyphs().vline,
                theme.fg(Tone::BorderDim),
            ))
        })
        .collect();
    frame.render_widget(
        Paragraph::new(edge),
        Rect::new(rect.x, rect.y, 1, rect.height),
    );
    let inner = Rect::new(
        rect.x.saturating_add(EDGE_W),
        rect.y,
        rect.width.saturating_sub(EDGE_W),
        rect.height,
    );
    let w = usize::from(inner.width);
    let current = app.thread.as_ref().map(|thread| thread.id.as_str());
    // 本窗口自己起的一轮也算当前对话在跑。
    let own_turn = app.turn.is_some();
    let running = |id: &str| app.sidebar.running.contains(id) || (own_turn && current == Some(id));
    let untitled = t(KEY_UNTITLED);
    let mut lines = vec![rule(&theme, &t(KEY_CURRENT), w)];
    match &app.thread {
        Some(thread) => {
            let mark = marker(running(&thread.id), false);
            let title = (thread.title.as_str(), untitled.as_str());
            lines.push(row(&theme, mark, "", title, theme.bold(Tone::Strong), w));
            if let Some(workspace) = thread.workspace.as_deref().filter(|ws| !ws.is_empty()) {
                let room = w.saturating_sub(WORKSPACE_INDENT.len());
                lines.push(Line::from(Span::styled(
                    format!("{WORKSPACE_INDENT}{}", one_line(workspace, room)),
                    theme.fg(Tone::Subtle),
                )));
            }
        }
        None => lines.push(muted(&theme, &t(KEY_NEW), w)),
    }
    lines.push(Line::default());
    lines.push(rule(&theme, &t(KEY_LIST), w));
    if app.listed.is_empty() {
        lines.push(muted(&theme, &t(KEY_EMPTY), w));
    } else {
        let room = usize::from(inner.height).saturating_sub(lines.len());
        let (shown, hidden) = fit_rows(app.listed.len(), room);
        let digits = ordinal(shown).to_string().len();
        for (index, thread) in app.listed.iter().enumerate().take(shown) {
            let is_current = current == Some(thread.id.as_str());
            let unread = !is_current && app.sidebar.unread.contains(&thread.id);
            let mark = marker(running(&thread.id), unread);
            let number = format!("{:>width$}. ", ordinal(index), width = digits);
            let tone = if is_current {
                Tone::Strong
            } else {
                Tone::Muted
            };
            let title = (thread.title.as_str(), untitled.as_str());
            let line = row(&theme, mark, &number, title, theme.fg(tone), w);
            lines.push(if is_current {
                fill(line, w, theme.selected())
            } else {
                line
            });
        }
        if hidden > 0 {
            lines.push(muted(&theme, &t!(KEY_MORE, count = hidden), w));
        }
    }
    frame.render_widget(Paragraph::new(lines), inner);
}

/// 一行：标记、序号、标题（按剩下的宽度截断，空标题用占位）。
fn row(
    theme: &Theme,
    mark: Marker,
    number: &str,
    (text, placeholder): (&str, &str),
    style: Style,
    w: usize,
) -> Line<'static> {
    let mark = match mark {
        Marker::Running => Span::styled(spinner(theme), theme.fg(Tone::Accent)),
        Marker::Unread => Span::styled(
            unread_glyph(theme.glyphs(), theme.motion_enabled()),
            theme.bold(Tone::Accent),
        ),
        Marker::Plain => Span::raw(" "),
    };
    let mut spans = vec![
        mark,
        Span::raw(" "),
        Span::styled(number.to_owned(), theme.fg(Tone::Subtle)),
    ];
    let room = w.saturating_sub(spans_width(&spans));
    spans.push(Span::styled(fit_title(text, placeholder, room), style));
    Line::from(spans)
}

/// 一行提示（新对话、列表为空、还有 N 条）：放不下就截断。
fn muted(theme: &Theme, text: &str, w: usize) -> Line<'static> {
    Line::from(Span::styled(truncate(text, w), theme.fg(Tone::Subtle)))
}

#[cfg(test)]
#[path = "sidebar_tests.rs"]
mod tests;
