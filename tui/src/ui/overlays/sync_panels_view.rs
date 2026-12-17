//! `/sync`、`/schedule`、`/secret-groups` 三块面板（记忆与规则面板也用）的通用画法（占满对话区，同 `/mobile`）：
//! 外框和标题、页签行、出错 / 说明行、各行（光标行高亮、小标题行变暗）、空列表说明、
//! 底部的确认 / 输入区；底边是按键说明。面板给什么画什么（[`crate::sync_panels::View`]）。

use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Clear, Paragraph};
use ratatui::Frame;

use super::mobile_panel::para;
use super::spread;
use crate::sync_panels::{Row, SyncOverlay, View};
use crate::text::{truncate, width};
use crate::theme::{Theme, Tone};
use crate::ui::fill;

/// 文字离边框几格。
const PAD: u16 = 2;
/// 页签之间的空。
const TAB_GAP: &str = "  ";
/// 左右两段之间至少留几格。
const MIN_GAP: usize = 2;
/// 光标行滚到离底边还有几行时开始往下滚。
const SCROLL_MARGIN: usize = 2;

/// 底边与提示行用的按键说明（按键、说明可以是语言键，画的时候再取语言）。
pub fn sync_panels_hints(theme: &Theme, panel: &SyncOverlay) -> Vec<(String, String)> {
    panel.view(theme.glyphs()).hints
}

fn tabs_line(theme: &Theme, tabs: &[(String, bool)]) -> Line<'static> {
    let mut spans = Vec::new();
    for (i, (name, current)) in tabs.iter().enumerate() {
        if i > 0 {
            spans.push(Span::raw(TAB_GAP));
        }
        let text = format!(" {name} ");
        spans.push(if *current {
            Span::styled(text, theme.selected())
        } else {
            Span::styled(text, theme.fg(Tone::Muted))
        });
    }
    Line::from(spans)
}

/// 一行：光标标记、左段（放不下就截断）、右段靠右。
fn row_line(theme: &Theme, row: &Row, here: bool, w: usize) -> Line<'static> {
    if row.heading {
        return Line::from(Span::styled(
            truncate(&row.left, w),
            theme.bold(Tone::Muted),
        ));
    }
    let g = theme.glyphs();
    let right = truncate(&row.right, w / 2);
    let room = w.saturating_sub(width(&right) + MIN_GAP + 2);
    let left = vec![
        Span::styled(if here { g.bar } else { " " }, theme.fg(Tone::Accent)),
        Span::raw(" "),
        Span::styled(truncate(&row.left, room), theme.bold(row.tone)),
    ];
    let right = vec![Span::styled(right, theme.fg(Tone::Muted))];
    let line = spread(left, right, w);
    if here {
        fill(line, w, theme.selected())
    } else {
        line
    }
}

/// 列表部分的各行，以及光标所在的行号。
fn list_lines(theme: &Theme, view: &View, w: usize) -> (Vec<Line<'static>>, usize) {
    let mut lines = vec![Line::default()];
    if !view.tabs.is_empty() {
        lines.push(tabs_line(theme, &view.tabs));
        lines.push(Line::default());
    }
    if let Some((text, tone)) = &view.banner {
        lines.extend(para(theme, text, *tone, w));
        lines.push(Line::default());
    }
    let mut focus = lines.len();
    if view.rows.is_empty() {
        lines.extend(para(theme, &view.empty, Tone::Subtle, w));
    }
    for (i, row) in view.rows.iter().enumerate() {
        let here = view.cursor == Some(i);
        if here {
            focus = lines.len();
        }
        lines.push(row_line(theme, row, here, w));
    }
    (lines, focus)
}

pub fn sync_panels(frame: &mut Frame, theme: &Theme, panel: &SyncOverlay, body: Rect) {
    draw_view(frame, theme, &panel.view(theme.glyphs()), body);
}

/// 照一份 [`View`] 画（`/git`、`/branches`、记忆与规则面板也用这套）。
pub fn draw_view(frame: &mut Frame, theme: &Theme, view: &View, body: Rect) {
    let area = Rect::new(1, body.y, body.width.saturating_sub(2), body.height);
    let pairs: Vec<(&str, &str)> = view
        .hints
        .iter()
        .map(|(k, d)| (k.as_str(), d.as_str()))
        .collect();
    let block = theme
        .bordered(Tone::BorderDim)
        .style(theme.bg(Tone::Surface))
        .title(Span::styled(
            format!(" {} ", view.title),
            theme.bold(Tone::Strong),
        ))
        .title_bottom(crate::ui::cards::keys_hint(theme, &pairs));
    let inner = block.inner(area);
    frame.render_widget(Clear, area);
    frame.render_widget(block, area);
    let text = Rect::new(
        inner.x + PAD,
        inner.y,
        inner.width.saturating_sub(PAD * 2),
        inner.height,
    );
    let w = usize::from(text.width);
    let footer: Vec<Line<'static>> = view
        .footer
        .iter()
        .flat_map(|(line, tone)| para(theme, line, *tone, w))
        .collect();
    // 确认 / 输入区贴底，上面空一行；列表在剩下的高度里按光标滚。
    let footer_h = if footer.is_empty() {
        0
    } else {
        footer.len() + 1
    };
    let footer_h = u16::try_from(footer_h).unwrap_or(u16::MAX).min(text.height);
    let list = Rect::new(text.x, text.y, text.width, text.height - footer_h);
    let (lines, focus) = list_lines(theme, view, w);
    let h = usize::from(list.height);
    let skip = (focus + SCROLL_MARGIN)
        .saturating_sub(h)
        .min(lines.len().saturating_sub(h));
    frame.render_widget(Paragraph::new(lines[skip..].to_vec()), list);
    if footer_h > 0 {
        let bottom = Rect::new(text.x, list.bottom() + 1, text.width, footer_h - 1);
        frame.render_widget(Paragraph::new(footer), bottom);
    }
}
