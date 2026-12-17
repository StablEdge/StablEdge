//! 助手回复的简单 Markdown（设计稿 §2）：粗体、列表 `•`、行内代码、代码块、标题。
//! 只认最常见的几种写法；认不出的原样显示。

use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};

use crate::text::{width, wrap_line};
use crate::theme::{Theme, Tone};

const FENCE: &str = "```";

/// 一行里的 `**粗体**` 和 `` `代码` `` 拆成带样式的片段。
fn inline(text: &str, theme: &Theme, base: Style) -> Vec<Span<'static>> {
    let code = theme.fg(Tone::Tool).patch(theme.bg(Tone::Surface2));
    let mut spans = Vec::new();
    let mut rest = text;
    let mut bold = false;
    while !rest.is_empty() {
        let next_bold = rest.find("**");
        let next_code = rest.find('`');
        let style = if bold {
            base.add_modifier(Modifier::BOLD)
        } else {
            base
        };
        match (next_bold, next_code) {
            (Some(b), c) if c.is_none_or(|c| b < c) => {
                spans.push(Span::styled(rest[..b].to_owned(), style));
                bold = !bold;
                rest = &rest[b + 2..];
            }
            (_, Some(c)) => {
                spans.push(Span::styled(rest[..c].to_owned(), style));
                let after = &rest[c + 1..];
                match after.find('`') {
                    Some(end) => {
                        spans.push(Span::styled(after[..end].to_owned(), code));
                        rest = &after[end + 1..];
                    }
                    None => {
                        spans.push(Span::styled(rest[c..].to_owned(), style));
                        rest = "";
                    }
                }
            }
            _ => {
                spans.push(Span::styled(rest.to_owned(), style));
                rest = "";
            }
        }
    }
    spans.retain(|s| !s.content.is_empty());
    spans
}

/// 列表项前缀：`- ` `* ` 变成 `• `，`1. ` 保留。返回（前缀，正文）。
fn list_item(line: &str) -> Option<(String, &str)> {
    let indent = line.len() - line.trim_start().len();
    let body = line.trim_start();
    if let Some(rest) = body.strip_prefix("- ").or_else(|| body.strip_prefix("* ")) {
        return Some((format!("{}• ", " ".repeat(indent)), rest));
    }
    let digits = body.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 && body[digits..].starts_with(". ") {
        return Some((
            format!("{}{} ", " ".repeat(indent), &body[..digits + 1]),
            &body[digits + 2..],
        ));
    }
    None
}

/// 把回复正文排成若干行。`first` 是首行的标记（`✦ `），续行用等宽空白对齐。
pub fn render(
    text: &str,
    theme: &Theme,
    first: Vec<Span<'static>>,
    max: usize,
) -> Vec<Line<'static>> {
    let indent = first.iter().map(|s| width(&s.content)).sum::<usize>();
    let pad = || vec![Span::raw(" ".repeat(indent))];
    let mut lead = Some(first);
    let take_lead = |lead: &mut Option<Vec<Span<'static>>>| lead.take().unwrap_or_else(pad);
    let mut out = Vec::new();
    let mut in_code = false;
    let code_bg = theme.bg(Tone::Surface2);
    for raw in text.trim_end().split('\n') {
        if raw.trim_start().starts_with(FENCE) {
            in_code = !in_code;
            let lang = raw.trim_start().trim_start_matches(FENCE).trim();
            if in_code && !lang.is_empty() {
                let head = format!("{:>w$}", lang, w = max.saturating_sub(indent));
                let mut spans = take_lead(&mut lead);
                spans.push(Span::styled(head, theme.fg(Tone::Subtle).patch(code_bg)));
                out.push(Line::from(spans));
            }
            continue;
        }
        if in_code {
            let room = max.saturating_sub(indent);
            for row in crate::text::wrap_plain(raw, room) {
                let fill = room.saturating_sub(width(&row));
                let mut spans = take_lead(&mut lead);
                spans.push(Span::styled(format!("{row}{}", " ".repeat(fill)), code_bg));
                out.push(Line::from(spans));
            }
            continue;
        }
        if raw.trim().is_empty() {
            let spans = take_lead(&mut lead);
            out.push(Line::from(spans));
            continue;
        }
        let heading = raw
            .trim_start()
            .strip_prefix('#')
            .map(|h| h.trim_start_matches('#').trim());
        let (prefix, body, style) = match (heading, list_item(raw)) {
            (Some(h), _) => (
                String::new(),
                h,
                Style::default().add_modifier(Modifier::BOLD),
            ),
            (None, Some((p, b))) => (p, b, Style::default()),
            (None, None) => (String::new(), raw, Style::default()),
        };
        let mut head = take_lead(&mut lead);
        let mut rest = pad();
        if !prefix.is_empty() {
            let bullet = prefix.replace('•', theme.glyphs().bullet);
            head.push(Span::styled(bullet.clone(), theme.fg(Tone::Accent)));
            rest.push(Span::raw(" ".repeat(width(&bullet))));
        }
        out.extend(wrap_line(head, rest, &inline(body, theme, style), max));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::Theme;

    fn plain(lines: &[Line<'_>]) -> Vec<String> {
        lines.iter().map(|l| l.to_string()).collect()
    }

    #[test]
    fn renders_lists_code_and_inline() {
        let theme = Theme::detect();
        let text = "已完成：\n- 新增 `a.md`，**放好**\n```rust\nfn x() {}\n```";
        let lines = render(text, &theme, vec![Span::raw("* ")], 30);
        let rows = plain(&lines);
        assert_eq!(rows[0], "* 已完成：");
        assert!(rows[1].starts_with("  ") && rows[1].contains("新增 a.md，放好"));
        assert!(rows[2].trim_end().ends_with("rust"));
        assert!(rows[3].starts_with("  fn x() {}"));
    }
}
