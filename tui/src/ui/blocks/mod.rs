//! 消息块 → 行（设计稿 §2）。第 1 列放标记，第 3 列起放正文，续行与正文对齐。

mod parts;
mod plan;
pub(crate) use parts::todo_rows;
use parts::{changes, error_box, group_line, todos, tool_lines};
pub(crate) use plan::{plan_body, status_tone};

use std::collections::BTreeMap;

use ratatui::style::Modifier;
use ratatui::text::{Line, Span};

use super::{fill, markdown, rule, spinner};
use crate::text::{duration, one_line, truncate, width, wrap_line, wrap_plain};
use crate::theme::{Theme, Tone};
use crate::transcript::{count_label, Block, Change, TodoItem, TodoState, Tool, ToolState};

/// 思考进行中只露最后几行。
const THINKING_TAIL: usize = 3;
/// 改动小条最长几格。
const CHANGE_BAR: u64 = 10;
/// 工具组里列几种工具名。
const GROUP_NAMES: usize = 3;
/// 正文缩进（标记 + 空格）。
const INDENT: &str = "  ";

/// 这一块前面要不要空一行。
fn gap_before(block: &Block, prev: Option<&Block>) -> bool {
    let Some(prev) = prev else {
        return false;
    };
    match block {
        Block::User(_) | Block::Divider(_) | Block::Todo(_) | Block::Changes { .. } => true,
        Block::Plan(_) => true,
        Block::Error { .. } | Block::Lines(_) => true,
        Block::Assistant { .. } | Block::Thinking { .. } => {
            matches!(
                prev,
                Block::Todo(_)
                    | Block::User(_)
                    | Block::Lines(_)
                    | Block::Changes { .. }
                    | Block::Plan(_)
            )
        }
        _ => matches!(prev, Block::User(_) | Block::Todo(_) | Block::Divider(_)),
    }
}

fn mark(theme: &Theme, glyph: &str, tone: Tone) -> Span<'static> {
    Span::styled(format!("{glyph} "), theme.fg(tone))
}

fn rest_pad(first: &[Span<'static>]) -> Vec<Span<'static>> {
    vec![Span::raw(" ".repeat(super::spans_width(first)))]
}

/// 渲染一块。`w` 是正文区宽度。
pub fn render(
    theme: &Theme,
    block: &Block,
    prev: Option<&Block>,
    w: usize,
    show_thinking: bool,
) -> Vec<Line<'static>> {
    let g = theme.glyphs();
    let mut out = Vec::new();
    if gap_before(block, prev) {
        out.push(Line::default());
    }
    match block {
        Block::User(text) => {
            let first = vec![Span::styled(
                format!("{} ", g.user),
                theme.bold(Tone::Accent),
            )];
            let body = [Span::styled(text.clone(), theme.bold(Tone::Strong))];
            for line in wrap_line(first.clone(), rest_pad(&first), &body, w) {
                out.push(fill(line, w, theme.bg(Tone::Surface)));
            }
        }
        Block::Assistant { text, .. } => {
            let first = vec![mark(theme, g.assistant, Tone::Accent)];
            out.extend(markdown::render(text, theme, first, w));
        }
        Block::Thinking { text, secs, .. } => {
            thinking(theme, text, *secs, w, show_thinking, &mut out)
        }
        Block::Tool(tool) => tool_lines(theme, tool, w, &mut out),
        Block::ToolGroup { tools, expanded } => {
            group_line(theme, tools, *expanded, w, &mut out);
            if *expanded {
                for tool in tools {
                    tool_lines(theme, tool, w, &mut out);
                }
            }
        }
        Block::Todo(items) => todos(theme, items, w, &mut out),
        Block::Plan(card) => plan::plan_block(theme, card, w, &mut out),
        Block::Subagent {
            name,
            task,
            outcome,
            ..
        } => {
            let (glyph, tone, tail) = match outcome {
                None => (
                    g.subagent.to_owned(),
                    Tone::Violet,
                    t!("tui:chat.block.subagentStart", task = task),
                ),
                Some((true, secs)) => (
                    g.ok.to_owned(),
                    Tone::Success,
                    format!("{task}  {}", duration(*secs)),
                ),
                Some((false, secs)) => (
                    g.fail.to_owned(),
                    Tone::Danger,
                    format!("{task}  {}", duration(*secs)),
                ),
            };
            let first = vec![mark(theme, &glyph, tone)];
            let body = [
                Span::styled(
                    t!("tui:chat.block.subagent", name = name),
                    theme.fg(Tone::Violet),
                ),
                Span::styled(tail, theme.fg(Tone::Muted)),
            ];
            out.extend(wrap_line(first.clone(), rest_pad(&first), &body, w));
        }
        Block::File { name, path } => {
            let first = vec![mark(theme, g.file, Tone::Accent)];
            let body = [
                Span::styled(t!("tui:chat.block.artifact"), theme.fg(Tone::Muted)),
                Span::styled(name.clone(), theme.bold(Tone::Strong)),
                Span::styled(format!("   {path}"), theme.fg(Tone::Subtle)),
            ];
            out.extend(wrap_line(first.clone(), rest_pad(&first), &body, w));
        }
        Block::Changes { heading, items } => changes(theme, heading, items, w, &mut out),
        Block::Divider(text) => out.push(rule(theme, text, w)),
        Block::Notice(text) => plain(theme, g.dot, Tone::Subtle, Tone::Subtle, text, w, &mut out),
        Block::Warn(text) => plain(
            theme,
            g.warn,
            Tone::Warning,
            Tone::Warning,
            text,
            w,
            &mut out,
        ),
        Block::Error { title, message } => error_box(theme, title, message, w, &mut out),
        Block::Retracted => out.push(Line::from(vec![
            mark(theme, g.retract, Tone::Subtle),
            Span::styled(t!("tui:chat.block.retracted"), theme.fg(Tone::Subtle)),
        ])),
        Block::Lines(lines) => out.extend(lines.iter().cloned()),
    }
    out
}

fn plain(
    theme: &Theme,
    glyph: &str,
    mark_tone: Tone,
    tone: Tone,
    text: &str,
    w: usize,
    out: &mut Vec<Line<'static>>,
) {
    let first = vec![mark(theme, glyph, mark_tone)];
    let body = [Span::styled(text.to_owned(), theme.fg(tone))];
    out.extend(wrap_line(first.clone(), rest_pad(&first), &body, w));
}

/// 「已思考 N 秒」那一行（前面带思考标记）。
fn thought(glyph: &str, secs: u64) -> String {
    format!("{glyph} {}", t!("tui:chat.block.thought", count = secs))
}

fn thinking(
    theme: &Theme,
    text: &str,
    secs: Option<u64>,
    w: usize,
    show: bool,
    out: &mut Vec<Line<'static>>,
) {
    let g = theme.glyphs();
    let style = theme.fg(Tone::Subtle).add_modifier(Modifier::ITALIC);
    let rows = wrap_plain(text.trim(), w.saturating_sub(4));
    match secs {
        Some(secs) if !show => {
            out.push(Line::from(vec![
                Span::styled(thought(g.thinking, secs), style),
                Span::styled(
                    format!("   {} Ctrl+T {}", g.expand, t!("tui:todo.expand")),
                    theme.fg(Tone::Subtle),
                ),
            ]));
            return;
        }
        Some(secs) => out.push(Line::from(Span::styled(thought(g.thinking, secs), style))),
        None => out.push(Line::from(vec![
            Span::styled(
                format!("{} {} ", g.thinking, t!("tui:chat.block.thinking")),
                style,
            ),
            Span::styled(spinner(theme), theme.fg(Tone::Accent)),
        ])),
    }
    let skip = if show {
        0
    } else {
        rows.len().saturating_sub(THINKING_TAIL)
    };
    let bar = Span::styled(format!("  {} ", g.vline), theme.fg(Tone::BorderDim));
    if skip > 0 {
        out.push(Line::from(vec![
            bar.clone(),
            Span::styled(
                format!(
                    "{} {}",
                    g.ellipsis,
                    t!("tui:chat.block.moreAbove", count = skip)
                ),
                style,
            ),
        ]));
    }
    for row in &rows[skip..] {
        out.push(Line::from(vec![
            bar.clone(),
            Span::styled(row.clone(), style),
        ]));
    }
}

/// 一段回复从这一块开始（前一块不是回复正文）：办公室里在它上面标出说话人。
pub fn starts_reply(block: &Block, prev: Option<&Block>) -> bool {
    matches!(block, Block::Assistant { .. }) && !matches!(prev, Some(Block::Assistant { .. }))
}

/// 在一段回复上面插一行说话人（办公室负责人，`App::lead_label`），放在块前的空行之后。
pub fn speaker(theme: &Theme, label: &str, lines: &mut Vec<Line<'static>>) {
    let at = usize::from(lines.first().is_some_and(|line| line.width() == 0));
    let row = Line::from(Span::styled(
        format!("{INDENT}{label}"),
        theme.bold(Tone::Accent),
    ));
    lines.insert(at, row);
}

#[cfg(test)]
#[path = "speaker_tests.rs"]
mod speaker_tests;
