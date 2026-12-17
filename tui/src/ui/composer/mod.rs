//! 输入区（设计稿 §1）：运行状态行、输入框（1~8 行，随内容长高）、快捷键提示行。
mod hints;
pub use hints::hint_line;

use ratatui::layout::{Position, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui::Frame;
use unicode_width::UnicodeWidthChar;

use super::{hints, spinner};
use crate::app::{App, Overlay};
use crate::editor::Item;
use crate::hitl::Prompt;
use crate::text::{duration, width};
use crate::theme::{Theme, Tone};
use crate::transcript::{Block, ToolState};

/// 输入框最多长到几行。
const MAX_ROWS: usize = 8;
/// 提示符 `› ` 占几格。
const PROMPT_W: usize = 2;
/// 打开模型浮层的键（Windows 终端能收到 Ctrl+M；其他平台 Ctrl+M 就是回车，用 Alt+M）。
pub const MODEL_KEY: &str = if cfg!(windows) { "Ctrl+M" } else { "Alt+M" };
/// 轮换会话模式的键；模式浮层里的直选数字。
pub const MODE_KEY: &str = "Ctrl+P";
pub const MODE_PICK_KEYS: &str = "1-4";

/// 提示行里的一对：键、说明。
type KeyPair<'a> = (&'a str, &'a str);

pub struct InputRows {
    pub rows: Vec<Line<'static>>,
    /// 光标在第几行第几格（相对文字区）。
    pub cursor: (u16, u16),
}

fn chip_style(theme: &Theme, available: bool, armed: bool) -> Style {
    let base = if available {
        theme.fg(Tone::Accent).patch(theme.bg(Tone::Surface2))
    } else {
        theme.fg(Tone::Subtle).add_modifier(Modifier::CROSSED_OUT)
    };
    if armed {
        base.add_modifier(Modifier::REVERSED)
    } else {
        base
    }
}

/// 把编辑器内容按宽度折成行，并算出光标位置。
pub fn input_rows(app: &App, inner_w: u16) -> InputRows {
    let theme = app.theme;
    let g = theme.glyphs();
    let max = usize::from(inner_w).saturating_sub(PROMPT_W).max(1);
    let editor = &app.editor;
    // 光标左边紧挨着的标签反显：再按 Backspace 就删它。
    let armed = editor.chip_before_cursor().map(|_| editor.cursor - 1);
    let mut rows: Vec<Vec<Span<'static>>> = vec![Vec::new()];
    let mut col = 0usize;
    let mut cursor = (0usize, 0usize);
    for (i, item) in editor.items.iter().enumerate() {
        if i == editor.cursor {
            cursor = (rows.len() - 1, col);
        }
        let (text, style) = match item {
            Item::Char('\n') => {
                rows.push(Vec::new());
                col = 0;
                continue;
            }
            Item::Char(c) => (c.to_string(), theme.fg(Tone::Strong)),
            Item::Chip(chip) => (
                format!(
                    "{}{} {}{}",
                    g.chip_l,
                    chip.kind_label(),
                    chip.name,
                    g.chip_r
                ),
                chip_style(&theme, chip.available, armed == Some(i)),
            ),
        };
        let w = match item {
            Item::Char(c) => c.width().unwrap_or(0),
            Item::Chip(_) => width(&text),
        };
        if col + w > max && col > 0 {
            rows.push(Vec::new());
            col = 0;
            if i == editor.cursor {
                cursor = (rows.len() - 1, 0);
            }
        }
        if let Some(row) = rows.last_mut() {
            row.push(Span::styled(text, style));
        }
        col += w;
    }
    if editor.cursor >= editor.items.len() {
        if col >= max {
            rows.push(Vec::new());
            col = 0;
        }
        cursor = (rows.len() - 1, col);
    }
    if editor.is_empty() {
        let style = theme.fg(Tone::Subtle);
        rows = vec![vec![Span::styled(placeholder(app), style)]];
    }
    // 光标那行要露出来：最多 MAX_ROWS 行，超出时从上面截。
    let skip = (cursor.0 + 1).saturating_sub(MAX_ROWS);
    let lines = rows
        .into_iter()
        .skip(skip)
        .take(MAX_ROWS)
        .map(Line::from)
        .collect();
    InputRows {
        rows: lines,
        cursor: ((cursor.0 - skip) as u16, cursor.1 as u16),
    }
}

fn placeholder(app: &App) -> String {
    if app.disconnected {
        return app.disconnected_hint();
    }
    match app.prompts.front() {
        Some(_) if app.card_folded => return t!("tui:chat.composer.cardFolded"),
        Some(Prompt::Approval(_)) => return t!("tui:chat.composer.approvalFirst"),
        Some(Prompt::Question(_) | Prompt::Secret(_) | Prompt::Confirm(_)) => {
            return t!("tui:chat.composer.questionTyping")
        }
        None => {}
    }
    if let Some(text) = app.plan_placeholder() {
        return text;
    }
    if app.turn.is_some() {
        t!("tui:chat.composer.queueHint")
    } else if app.transcript.blocks.len() <= 1 {
        t!("tui:chat.composer.start")
    } else {
        t!("tui:chat.composer.continue")
    }
}

/// 卡片展开着（键盘归卡片）。
fn card_active(app: &App) -> bool {
    !app.prompts.is_empty() && !app.card_folded
}

pub fn input_box(frame: &mut Frame, app: &App, area: Rect, input: InputRows) {
    let theme = app.theme;
    let g = theme.glyphs();
    let dim = card_active(app) || app.disconnected;
    let block = theme.bordered(if dim { Tone::BorderDim } else { Tone::Border });
    let inner = block.inner(area);
    frame.render_widget(block, area);
    let prompt_tone = if dim { Tone::Subtle } else { Tone::Accent };
    for (i, line) in input.rows.into_iter().enumerate() {
        let y = inner.y + i as u16;
        let mut spans = vec![Span::styled(
            if i == 0 {
                format!("{} ", g.user)
            } else {
                "  ".to_owned()
            },
            theme.bold(prompt_tone),
        )];
        spans.extend(line.spans);
        frame.render_widget(
            Paragraph::new(Line::from(spans)),
            Rect::new(inner.x, y, inner.width, 1),
        );
    }
    // 除了「/」菜单，所有浮层都自己管光标（新加的浮层默认也是）。
    let overlay_owns = app.mobile.card_open()
        || app
            .overlay
            .as_ref()
            .is_some_and(|o| !matches!(o, Overlay::Slash(_)));
    if !dim && !overlay_owns {
        let (row, col) = input.cursor;
        let x = inner.x + PROMPT_W as u16 + col;
        frame.set_cursor_position(Position::new(x.min(inner.right()), inner.y + row));
    }
}

/// 正在跑的工具名；没有就说在想 / 在写。
fn activity(app: &App) -> String {
    let start = app.transcript.turn_start.min(app.transcript.blocks.len());
    for block in app.transcript.blocks[start..].iter().rev() {
        match block {
            Block::Tool(tool) if tool.state == ToolState::Running => {
                return t!("tui:chat.composer.running", tool = tool.name)
            }
            Block::Thinking { secs: None, .. } => return t!("tui:chat.composer.thinking"),
            Block::Assistant { .. } => return t!("tui:chat.composer.replying"),
            _ => {}
        }
    }
    t!("tui:chat.composer.thinking")
}

pub fn running_line(frame: &mut Frame, app: &App, area: Rect) {
    if let Some(target) = app.modes.confirm {
        return hints::mode_confirm_line(frame, app, target, area);
    }
    let theme = app.theme;
    let g = theme.glyphs();
    let sep = Span::styled("  ·  ", theme.fg(Tone::Subtle));
    let mut left: Vec<Span<'static>> = vec![Span::raw(" ")];
    // 右侧：（按键，说明）；说明为空就不显示。
    let abort = t!("tui:chat.composer.abortTurn");
    let mut right: (&str, String) = ("Esc", abort.clone());
    let waited = duration(app.waiting_secs());
    match app.prompts.front() {
        Some(Prompt::Approval(_)) => {
            left.push(Span::styled(
                format!("{} {}", g.warn, t!("tui:status.awaitingApproval")),
                theme.bold(Tone::Warning),
            ));
            left.extend([
                sep.clone(),
                Span::styled(t!("tui:chat.composer.paused"), theme.fg(Tone::Muted)),
                sep.clone(),
            ]);
            left.push(Span::styled(waited, theme.fg(Tone::Muted)));
            right = ("Ctrl+C", abort);
        }
        Some(Prompt::Question(_) | Prompt::Secret(_) | Prompt::Confirm(_)) => {
            left.push(Span::styled(
                format!("{} {}", g.ask, t!("tui:chat.composer.agentAsking")),
                theme.bold(Tone::Accent),
            ));
            left.extend([
                sep.clone(),
                Span::styled(t!("tui:chat.composer.paused"), theme.fg(Tone::Muted)),
            ]);
            right = ("Ctrl+C", abort);
        }
        None => match &app.turn {
            Some(turn) if turn.aborting => {
                left.push(Span::styled(
                    format!("{} {}", spinner(&theme), t!("tui:chat.aborting")),
                    theme.fg(Tone::Warning),
                ));
            }
            Some(turn) => {
                left.push(Span::styled(
                    format!("{} {}", spinner(&theme), activity(app)),
                    theme.bold(Tone::Accent),
                ));
                left.extend([
                    sep.clone(),
                    Span::styled(
                        t!(
                            "tui:chat.composer.elapsed",
                            time = duration(turn.started.elapsed().as_secs())
                        ),
                        theme.fg(Tone::Muted),
                    ),
                ]);
                if turn.tools > 0 {
                    let tools = t!("tui:chat.turn.tools", count = turn.tools);
                    left.extend([sep.clone(), Span::styled(tools, theme.fg(Tone::Muted))]);
                }
            }
            None => right = ("", String::new()),
        },
    }
    if !app.queued.is_empty() {
        left.extend([
            sep,
            Span::styled(
                t!("tui:chat.composer.queued", count = app.queued.len()),
                theme.fg(Tone::Accent),
            ),
        ]);
    }
    if !app.prompts.is_empty() && app.card_folded {
        right = ("Enter", t!("tui:chat.composer.foldedHint"));
    }
    let (key, desc) = right;
    let mut right_spans = Vec::new();
    if !desc.is_empty() {
        right_spans = vec![
            Span::styled(format!("{key} "), theme.bold(Tone::Muted)),
            Span::styled(format!("{desc} "), theme.fg(Tone::Subtle)),
        ];
    }
    let gap = usize::from(area.width)
        .saturating_sub(super::spans_width(&left) + super::spans_width(&right_spans));
    left.push(Span::raw(" ".repeat(gap)));
    left.extend(right_spans);
    frame.render_widget(Paragraph::new(Line::from(left)), area);
}
