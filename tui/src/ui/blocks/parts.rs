//! 消息块的各个部件：工具行、工具组、待办、改动清单、错误框。

use super::*;
use crate::text::tail_fit;

/// `C:\x`、`\\server\x`、`/x` 这类绝对路径。
fn is_absolute(path: &str) -> bool {
    path.starts_with(['/', '\\']) || path.as_bytes().get(1) == Some(&b':')
}

pub(super) fn state_mark(theme: &Theme, state: ToolState) -> Span<'static> {
    let g = theme.glyphs();
    match state {
        ToolState::Running => mark(theme, spinner(theme), Tone::Accent),
        ToolState::Ok => mark(theme, g.ok, Tone::Success),
        ToolState::Failed => mark(theme, g.fail, Tone::Danger),
        ToolState::Waiting => mark(theme, g.warn, Tone::Warning),
    }
}

pub(super) fn tool_lines(theme: &Theme, tool: &Tool, w: usize, out: &mut Vec<Line<'static>>) {
    let g = theme.glyphs();
    let time = match (tool.state, tool.elapsed) {
        (ToolState::Running, _) => duration(tool.started.elapsed().as_secs()),
        (_, Some(d)) => format!("{:.1}s", d.as_secs_f64()),
        _ => String::new(),
    };
    let head = vec![
        state_mark(theme, tool.state),
        Span::styled(format!("{}  ", tool.name), theme.bold(Tone::Tool)),
    ];
    let room = w.saturating_sub(crate::ui::spans_width(&head) + width(&time) + 2);
    let summary = one_line(&tool.summary, room);
    let mut spans = head;
    spans.push(Span::styled(summary.clone(), theme.fg(Tone::Strong)));
    let used = crate::ui::spans_width(&spans);
    spans.push(Span::raw(" ".repeat(w.saturating_sub(used + width(&time)))));
    spans.push(Span::styled(time, theme.fg(Tone::Subtle)));
    out.push(Line::from(spans));
    if let Some(result) = &tool.result {
        let tone = if tool.state == ToolState::Failed {
            Tone::Danger
        } else {
            Tone::Muted
        };
        out.push(Line::from(vec![
            Span::styled(format!("  {} ", g.result), theme.fg(Tone::BorderDim)),
            Span::styled(truncate(result, w.saturating_sub(4)), theme.fg(tone)),
        ]));
    }
}

pub(super) fn group_line(
    theme: &Theme,
    tools: &[Tool],
    expanded: bool,
    w: usize,
    out: &mut Vec<Line<'static>>,
) {
    let g = theme.glyphs();
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for t in tools {
        *counts.entry(t.name.as_str()).or_default() += 1;
    }
    let mut counts: Vec<(&str, usize)> = counts.into_iter().collect();
    counts.sort_by(|a, b| b.1.cmp(&a.1));
    let names: Vec<String> = counts
        .iter()
        .take(GROUP_NAMES)
        .map(|(n, c)| format!("{n} ×{c}"))
        .collect();
    let toggle = if expanded {
        t!("tui:todo.collapse")
    } else {
        t!("tui:todo.expand")
    };
    let line = Line::from(vec![
        mark(theme, g.ok, Tone::Success),
        Span::styled(
            format!("{}  ", t!("tui:chat.turn.tools", count = tools.len())),
            theme.bold(Tone::Strong),
        ),
        Span::styled(names.join(" · "), theme.fg(Tone::Tool)),
        Span::styled(
            format!("   {} Ctrl+O {toggle}", g.expand),
            theme.fg(Tone::Subtle),
        ),
    ]);
    let _ = w;
    out.push(line);
}

pub(super) fn todos(theme: &Theme, items: &[TodoItem], w: usize, out: &mut Vec<Line<'static>>) {
    let g = theme.glyphs();
    out.push(Line::from(vec![
        mark(theme, g.todo, Tone::Strong),
        Span::styled(count_label(items), theme.bold(Tone::Strong)),
    ]));
    todo_rows(theme, items, w, out);
}

/// 待办条目（对话流里的待办块和展开的停靠列表共用）。
pub(crate) fn todo_rows(theme: &Theme, items: &[TodoItem], w: usize, out: &mut Vec<Line<'static>>) {
    let g = theme.glyphs();
    for item in items {
        let text = &item.content;
        let (glyph, gtone, style) = match item.state {
            TodoState::Done => (
                g.ok,
                Tone::Success,
                theme.fg(Tone::Subtle).add_modifier(Modifier::CROSSED_OUT),
            ),
            TodoState::Active => (g.todo_active, Tone::Accent, theme.bold(Tone::Strong)),
            TodoState::Pending => (g.todo_pending, Tone::Muted, theme.fg(Tone::Muted)),
        };
        let first = vec![Span::raw(INDENT), mark(theme, glyph, gtone)];
        let body = [Span::styled(text.clone(), style)];
        out.extend(wrap_line(first.clone(), rest_pad(&first), &body, w));
    }
}

/// `+++---` 小条：按增删比例分 [`CHANGE_BAR`] 格。
pub(super) fn change_bar(c: &Change) -> (usize, usize) {
    let total = c.added + c.removed;
    if total == 0 {
        return (0, 0);
    }
    let cells = total.min(CHANGE_BAR);
    let plus = (c.added * cells).div_ceil(total).min(cells);
    (plus as usize, (cells - plus) as usize)
}

/// 改动文件的公共目录（含末尾分隔符）。没有项目时路径是绝对的，整段写一遍太长，
/// 卡里只写相对路径，公共目录放在底下一行（稿子 06：「路径相对…」）。
pub(super) fn common_dir(items: &[Change]) -> Option<String> {
    let is_sep = |c: char| c == '/' || c == '\\';
    let first = &items.first()?.path;
    let mut end = first.rfind(is_sep)? + 1;
    for item in &items[1..] {
        let shared = first
            .char_indices()
            .zip(item.path.chars())
            .take_while(|((_, a), b)| a == b)
            .filter(|((_, a), _)| is_sep(*a))
            .map(|((i, _), _)| i + 1)
            .last()?;
        end = end.min(shared);
    }
    Some(first[..end].to_owned())
}

pub(super) fn changes(
    theme: &Theme,
    heading: &str,
    items: &[Change],
    w: usize,
    out: &mut Vec<Line<'static>>,
) {
    let g = theme.glyphs();
    let c = crate::ui::corners(theme);
    let added: u64 = items.iter().map(|c| c.added).sum();
    let removed: u64 = items.iter().map(|c| c.removed).sum();
    let inner = w.saturating_sub(4);
    let border = theme.fg(Tone::BorderDim);
    let right = format!(" /changes {} · Ctrl+D ", t!("tui:chat.change.viewDiff"));
    let title = format!(" {heading} ");
    let stats = format!("+{added} -{removed} ");
    let used = 2 + width(&title) + width(&stats) + width(&right) + 1;
    out.push(Line::from(vec![
        Span::styled(format!("{}{}", c[0], g.hline), border),
        Span::styled(title, theme.bold(Tone::Strong)),
        Span::styled(format!("+{added} "), theme.fg(Tone::Success)),
        Span::styled(format!("-{removed} "), theme.fg(Tone::Danger)),
        Span::styled(g.hline.repeat(w.saturating_sub(used)), border),
        Span::styled(right, theme.fg(Tone::Subtle)),
        Span::styled(c[1], border),
    ]));
    let base = common_dir(items).filter(|_| items.iter().all(|i| is_absolute(&i.path)));
    let cut = base.as_ref().map_or(0, String::len);
    for item in items {
        let (kind, tone) = match item.kind {
            '+' => (format!("+ {}", t!("tui:chat.change.added")), Tone::Success),
            '-' => (format!("- {}", t!("tui:chat.change.removed")), Tone::Danger),
            _ => (
                format!("~ {}", t!("tui:chat.change.modified")),
                Tone::Warning,
            ),
        };
        let (plus, minus) = change_bar(item);
        let nums = format!("+{} -{}", item.added, item.removed);
        let tail_w = width(&nums) + 2 + CHANGE_BAR as usize;
        let path = truncate(
            &item.path[cut..],
            inner.saturating_sub(width(&kind) + 2 + tail_w + 1),
        );
        let gap = inner.saturating_sub(width(&kind) + 2 + width(&path) + tail_w);
        out.push(Line::from(vec![
            Span::styled(format!("{} ", g.vline), border),
            Span::styled(format!("{kind}  "), theme.fg(tone)),
            Span::styled(path, theme.fg(Tone::Strong)),
            Span::raw(" ".repeat(gap)),
            Span::styled(format!("+{}", item.added), theme.fg(Tone::Success)),
            Span::styled(format!(" -{}  ", item.removed), theme.fg(Tone::Danger)),
            Span::styled("+".repeat(plus), theme.fg(Tone::Success)),
            Span::styled("-".repeat(minus), theme.fg(Tone::Danger)),
            Span::raw(" ".repeat(CHANGE_BAR as usize - plus - minus)),
            Span::styled(format!(" {}", g.vline), border),
        ]));
    }
    if let Some(base) = base {
        let note = t!(
            "tui:chat.change.relativeTo",
            base = tail_fit(&base, inner.saturating_sub(5))
        );
        out.push(Line::from(vec![
            Span::styled(format!("{} ", g.vline), border),
            Span::styled(note.clone(), theme.fg(Tone::Subtle)),
            Span::raw(" ".repeat(inner.saturating_sub(width(&note)))),
            Span::styled(format!(" {}", g.vline), border),
        ]));
    }
    let bottom = format!("{}{}{}", c[2], g.hline.repeat(w.saturating_sub(2)), c[3]);
    out.push(Line::from(Span::styled(bottom, border)));
}

pub(super) fn error_box(
    theme: &Theme,
    title: &str,
    message: &str,
    w: usize,
    out: &mut Vec<Line<'static>>,
) {
    let g = theme.glyphs();
    let c = crate::ui::corners(theme);
    let tone = theme.fg(Tone::Danger);
    let head = format!(" {} {title} ", g.fail);
    out.push(Line::from(vec![
        Span::styled(format!("{}{}", c[0], g.hline), tone),
        Span::styled(head.clone(), theme.bold(Tone::Danger)),
        Span::styled(
            format!(
                "{}{}",
                g.hline.repeat(w.saturating_sub(3 + width(&head))),
                c[1]
            ),
            tone,
        ),
    ]));
    for row in wrap_plain(message, w.saturating_sub(4)) {
        let pad = w.saturating_sub(4 + width(&row));
        out.push(Line::from(vec![
            Span::styled(format!("{} ", g.vline), tone),
            Span::styled(row, theme.fg(Tone::Strong)),
            Span::raw(" ".repeat(pad)),
            Span::styled(format!(" {}", g.vline), tone),
        ]));
    }
    out.push(Line::from(Span::styled(
        format!("{}{}{}", c[2], g.hline.repeat(w.saturating_sub(2)), c[3]),
        tone,
    )));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ch(path: &str) -> Change {
        Change {
            kind: '+',
            path: path.to_owned(),
            added: 1,
            removed: 0,
        }
    }

    #[test]
    fn common_dir_stops_at_a_separator() {
        let one = [ch(r"D:\w\home\demo\a.txt")];
        assert_eq!(common_dir(&one).as_deref(), Some(r"D:\w\home\demo\"));
        let two = [ch(r"D:\w\home\demo\a.txt"), ch(r"D:\w\home\docs\b.md")];
        assert_eq!(common_dir(&two).as_deref(), Some(r"D:\w\home\"));
        let apart = [ch("/a/x"), ch("b/y")];
        assert_eq!(common_dir(&apart), None);
        assert!(is_absolute(r"C:\x") && is_absolute("/x") && !is_absolute("src/a.rs"));
    }
}
