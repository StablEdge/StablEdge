//! 运行中停靠在输入框上方的 Complex 方案进度条：一行 `≡ 方案 2/5 · 标题 · ▸ 当前步骤 / 子任务   执行中`。
//! 数据来自 `crate::harness`（流帧投影），只在轮次进行中、方案还在走时露出；收尾总结一开始就收起。

use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui::Frame;

use super::spans_width;
use crate::app::App;
use crate::harness::HarnessProgress;
use crate::i18n::{t, tf};
use crate::text::{truncate, width};
use crate::theme::Tone;

/// 计数：`方案 2/5`。
const KEY_COUNT: &str = "tui:harness.count";
/// 没有正在做的步骤时（复用图形版待办条的键）。
const KEY_ALL_DONE: &str = "chat:todo.allDone";
const KEY_WAITING_NEXT: &str = "chat:todo.waitingNext";
/// 段与段之间、步骤和子任务之间的分隔。
const SEP: &str = "  \u{b7}  ";
const SUB_SEP: &str = " / ";
/// 方案标题最多占多少格，剩下的留给当前步骤。
const TITLE_MAX_CELLS: usize = 24;

/// 进度条那一行。`w` 是可用宽度（显示格数）。
pub fn line(app: &App, progress: &HarnessProgress, w: usize) -> Line<'static> {
    let theme = app.theme;
    let g = theme.glyphs();
    let current = progress.current_step();
    let tag = current
        .and_then(|(_, step)| step.status.tag_key())
        .map(t)
        .unwrap_or_default();
    let mut right = Vec::new();
    if !tag.is_empty() {
        right.push(Span::styled(format!("{tag} "), theme.fg(Tone::Accent)));
    }
    let done = progress.done_count().to_string();
    let total = progress.steps.len().to_string();
    let count = tf(KEY_COUNT, &[("done", &done), ("total", &total)]);
    let lead = format!(" {} ", g.todo);
    let title = truncate(progress.title.trim(), TITLE_MAX_CELLS);
    let title = if title.is_empty() {
        String::new()
    } else {
        format!("{title}{SEP}")
    };
    let (doing, headline) = match current {
        Some((_, step)) => {
            let text = match progress.current_sub() {
                Some(sub) => format!("{}{SUB_SEP}{}", step.content, sub.doing()),
                None => step.content.clone(),
            };
            (format!("{} ", g.todo_active), text)
        }
        None if progress.done_count() == progress.steps.len() => (String::new(), t(KEY_ALL_DONE)),
        None => (String::new(), t(KEY_WAITING_NEXT)),
    };
    let fixed = width(&lead)
        + width(&count)
        + width(SEP)
        + width(&title)
        + width(&doing)
        + spans_width(&right)
        + 1;
    let headline = truncate(&headline, w.saturating_sub(fixed));
    let mut spans = vec![
        Span::styled(lead, theme.fg(Tone::Accent)),
        Span::styled(count, theme.bold(Tone::Strong)),
        Span::styled(SEP, theme.fg(Tone::Subtle)),
        Span::styled(title, theme.fg(Tone::Muted)),
        Span::styled(doing, theme.fg(Tone::Accent)),
        Span::styled(headline, theme.fg(Tone::Strong)),
    ];
    let gap = w.saturating_sub(spans_width(&spans) + spans_width(&right));
    spans.push(Span::raw(" ".repeat(gap)));
    spans.extend(right);
    Line::from(spans)
}

/// 要露就占 `body` 最底下一行画上（浅底，同待办条），返回剩给对话流和停靠卡片的区域；
/// 对话流不够 `min_flow` 行时不画。
pub fn place(frame: &mut Frame, app: &App, body: Rect, text_w: u16, min_flow: u16) -> Rect {
    let Some(progress) = app.harness.docked(app.turn.is_some()) else {
        return body;
    };
    if body.height <= min_flow {
        return body;
    }
    let rect = Rect::new(1, body.bottom() - 1, text_w, 1);
    let row = line(app, progress, usize::from(text_w));
    let style = app.theme.bg(Tone::Surface);
    frame.render_widget(Paragraph::new(row).style(style), rect);
    Rect {
        height: body.height - 1,
        ..body
    }
}
