//! 运行中停靠在输入框上方的待办条：一行 `≡ 待办 2/5 · ▸ 当前项`，Ctrl+O 展开成列表。
//! 停靠规则见 `transcript::todo`（只在轮次进行中，和图形版不同）。

use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui::Frame;

use super::blocks::todo_rows;
use super::spans_width;
use crate::app::App;
use crate::i18n::{t, tf};
use crate::text::width;
use crate::theme::Tone;
use crate::transcript::{dock_parts, TodoItem, TodoState};

/// 展开时列表最多露几项，多出的折成一行「还有 N 项」。
const LIST_MAX: usize = 8;
/// 展开 / 收起的键。
const TOGGLE_KEY: &str = "Ctrl+O";
/// 计数和当前项之间的分隔。
const SEP: &str = "  \u{b7}  ";

/// 待办条的全部行（收起时一行）。`w` 是可用宽度（显示格数）。
pub fn lines(app: &App, items: &[TodoItem], w: usize) -> Vec<Line<'static>> {
    let theme = app.theme;
    let g = theme.glyphs();
    let expanded = app.transcript.todo_expanded;
    let toggle = t(if expanded {
        "tui:todo.collapse"
    } else {
        "tui:todo.expand"
    });
    let right = vec![
        Span::styled(format!("{TOGGLE_KEY} "), theme.bold(Tone::Muted)),
        Span::styled(format!("{toggle} "), theme.fg(Tone::Subtle)),
    ];
    let active = items.iter().position(|i| i.state == TodoState::Active);
    let lead = format!(" {} ", g.todo);
    let doing = match active {
        Some(_) => format!("{} ", g.todo_active),
        None => String::new(),
    };
    let fixed = width(&lead) + width(SEP) + width(&doing) + spans_width(&right) + 1;
    let (count, headline) = dock_parts(items, w.saturating_sub(fixed));
    let mut head = vec![
        Span::styled(lead, theme.fg(Tone::Accent)),
        Span::styled(count, theme.bold(Tone::Strong)),
        Span::styled(SEP, theme.fg(Tone::Subtle)),
        Span::styled(doing, theme.fg(Tone::Accent)),
        Span::styled(headline, theme.fg(Tone::Strong)),
    ];
    let gap = w.saturating_sub(spans_width(&head) + spans_width(&right));
    head.push(Span::raw(" ".repeat(gap)));
    head.extend(right);
    let mut out = vec![Line::from(head)];
    if !expanded {
        return out;
    }
    // 项太多时从当前项的前一项开始露，保证当前项看得见。
    let start = active
        .unwrap_or_default()
        .saturating_sub(1)
        .min(items.len().saturating_sub(LIST_MAX));
    let end = (start + LIST_MAX).min(items.len());
    todo_rows(&theme, &items[start..end], w, &mut out);
    let hidden = items.len() - (end - start);
    if hidden > 0 {
        let count = hidden.to_string();
        out.push(Line::from(Span::styled(
            format!("   {}", tf("tui:todo.more", &[("count", &count)])),
            theme.fg(Tone::Subtle),
        )));
    }
    out
}

/// 画在 `area` 里（浅底，和停靠卡片一样跟对话流分开）。
pub fn draw(frame: &mut Frame, app: &App, lines: Vec<Line<'static>>, area: Rect) {
    let style = app.theme.bg(Tone::Surface);
    frame.render_widget(Paragraph::new(lines).style(style), area);
}
