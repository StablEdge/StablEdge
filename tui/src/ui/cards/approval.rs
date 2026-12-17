//! 工具审批卡（`png/04-approval.png`）：改动预览、命令、入参表、按钮。

use super::*;

pub(super) fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 卡片开头那句里地点的占位符：地点单独着色，按它把整句切成前后两段。
const PLACE_SLOT: &str = "{{place}}";

/// 「Agent 想在…里…」：地点前、地点后两段（当前语言）。
fn around_place(key: &str) -> (String, String) {
    let text = crate::i18n::t(key);
    match text.split_once(PLACE_SLOT) {
        Some((before, after)) => (before.to_owned(), after.to_owned()),
        None => (text, String::new()),
    }
}

/// 改动预览：`-` 旧行（del 底）、`+` 新行（add 底）。
pub(super) fn diff_rows(input: &Value) -> Vec<(char, String)> {
    let mut rows = Vec::new();
    let mut pair = |old: &str, new: &str| {
        rows.extend(old.lines().map(|l| ('-', l.to_owned())));
        rows.extend(new.lines().map(|l| ('+', l.to_owned())));
    };
    if let Some(edits) = input.get("edits").and_then(Value::as_array) {
        for e in edits {
            pair(s(e, "old_text"), s(e, "new_text"));
        }
    } else if !s(input, "delete_text").is_empty() {
        pair(s(input, "delete_text"), "");
    } else if !s(input, "old_text").is_empty() || !s(input, "new_text").is_empty() {
        pair(s(input, "old_text"), s(input, "new_text"));
    } else {
        pair("", s(input, "content"));
    }
    rows
}

pub(super) fn approval(app: &App, a: &Approval, inner: usize, pending: usize) -> Card {
    let theme = app.theme;
    let g = theme.glyphs();
    let input = &a.input;
    let action = action_label(&a.tool_name, input);
    let place = match app.thread.as_ref().and_then(|t| t.workspace.clone()) {
        Some(ws) => vec![Span::styled(
            t!("tui:chat.approval.placeProject", ws = ws),
            theme.fg(Tone::Tool),
        )],
        None => vec![Span::styled(
            t!("tui:chat.approval.placeThread"),
            theme.fg(Tone::Strong),
        )],
    };
    let mut body = vec![Line::default()];
    let muted = theme.fg(Tone::Strong);
    match (a.tool_name.as_str(), s(input, "action")) {
        ("text_file", "create" | "modify") => {
            let key = if s(input, "action") == "create" {
                "tui:chat.approval.createIn"
            } else {
                "tui:chat.approval.modifyIn"
            };
            let (before, after) = around_place(key);
            let mut head = vec![Span::styled(before, muted)];
            head.extend(place);
            head.push(Span::styled(after, muted));
            body.push(padded(head));
            let path = s(input, "path");
            let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
            body.push(padded(vec![
                Span::styled(name.to_owned(), theme.bold(Tone::Strong)),
                Span::styled(
                    format!(
                        "    {}",
                        truncate(path, inner.saturating_sub(width(name) + 4))
                    ),
                    theme.fg(Tone::Subtle),
                ),
            ]));
            body.push(Line::default());
            let rows = diff_rows(input);
            let shown = if app.card_expanded {
                rows.len()
            } else {
                rows.len().min(DIFF_PREVIEW)
            };
            for (sign, text) in &rows[..shown] {
                let (tone, bg) = if *sign == '-' {
                    (Tone::Danger, Tone::DelBg)
                } else {
                    (Tone::Success, Tone::AddBg)
                };
                let line = Line::from(vec![
                    Span::raw(PAD),
                    Span::styled(format!("{sign} "), theme.fg(tone)),
                    Span::styled(
                        truncate(text, inner.saturating_sub(2)),
                        theme.fg(Tone::Strong),
                    ),
                ]);
                body.push(fill(line, inner + PAD.len(), theme.bg(bg)));
            }
            let added = rows.iter().filter(|(c, _)| *c == '+').count();
            let removed = rows.len() - added;
            if shown < rows.len() {
                body.push(padded(vec![
                    Span::styled(
                        t!(
                            "tui:chat.approval.moreLines",
                            ellipsis = g.ellipsis,
                            count = rows.len() - shown
                        ),
                        theme.fg(Tone::Subtle),
                    ),
                    Span::styled(
                        format!(
                            "   {}   ",
                            t!("tui:chat.approval.totals", added = added, removed = removed)
                        ),
                        theme.fg(Tone::Subtle),
                    ),
                    Span::styled(t!("tui:chat.approval.fullDiff"), theme.fg(Tone::Muted)),
                ]));
            }
        }
        ("terminal" | "shell", _) => {
            let (before, after) = around_place("tui:chat.approval.commandIn");
            let mut head = vec![Span::styled(before, muted)];
            head.extend(place);
            head.push(Span::styled(after, muted));
            body.push(padded(head));
            body.push(Line::default());
            for row in wrap_plain(
                &format!("$ {}", s(input, "command")),
                inner.saturating_sub(2),
            ) {
                let line = padded(vec![Span::styled(
                    format!(" {row}"),
                    theme.fg(Tone::Strong),
                )]);
                body.push(fill(line, inner + PAD.len(), theme.bg(Tone::Surface2)));
            }
            let cwd = s(input, "working_directory");
            if !cwd.is_empty() {
                body.push(padded(vec![Span::styled(
                    t!("tui:chat.approval.cwd", cwd = cwd),
                    theme.fg(Tone::Subtle),
                )]));
            }
        }
        _ => {
            body.push(padded(vec![Span::styled(
                t!("tui:chat.approval.callTool", tool = a.tool_name),
                muted,
            )]));
            body.push(Line::default());
            if let Some(map) = input.as_object() {
                let rows = if app.card_expanded {
                    map.len()
                } else {
                    PARAM_ROWS
                };
                for (k, v) in map.iter().take(rows) {
                    let value = v.as_str().map_or_else(|| v.to_string(), str::to_owned);
                    body.push(padded(vec![
                        Span::styled(format!("{k:<14}"), theme.fg(Tone::Muted)),
                        Span::styled(
                            one_line(&value, PARAM_VALUE_MAX.min(inner.saturating_sub(15))),
                            theme.fg(Tone::Strong),
                        ),
                    ]));
                }
            }
        }
    }
    body.push(Line::default());
    for (i, line) in buttons(&theme, a, inner).into_iter().enumerate() {
        if i > 0 {
            body.push(Line::default());
        }
        body.push(line);
    }
    body.push(Line::default());
    body.push(padded(vec![Span::styled(
        t!("tui:chat.approval.categoryNote"),
        theme.fg(Tone::Subtle),
    )]));
    let right = if pending > 0 {
        Line::from(Span::styled(
            format!(" {} ", t!("tui:chat.approval.pending", count = pending)),
            theme.fg(Tone::Subtle),
        ))
    } else {
        Line::default()
    };
    Card {
        tone: Tone::Warning,
        title: Line::from(vec![
            Span::styled(
                format!(" {} {} ", g.warn, t!("tui:chat.approval.title")),
                theme.badge(Tone::Warning, Tone::OnWarning),
            ),
            Span::styled(
                format!("  {} · {action} ", a.tool_name),
                theme.bold(Tone::Warning),
            ),
        ]),
        right,
        bottom: keys_hint(
            &theme,
            &[
                (g.arrows_lr, "tui:common.keys.select"),
                ("Enter", "tui:common.keys.confirm"),
                ("tui:chat.approval.orPress", ""),
                ("Y / A / T / N", ""),
            ],
        ),
        body,
        bg: None,
        focus: None,
    }
}

/// 按钮行：放不下就换行（稿子 08 的 80 列），不让「拒绝」被截掉。
pub(super) fn buttons(theme: &Theme, a: &Approval, inner: usize) -> Vec<Line<'static>> {
    let mut lines = Vec::new();
    let mut spans = vec![Span::raw(PAD)];
    for (i, b) in a.buttons().iter().enumerate() {
        let mut one = Vec::new();
        let key_tone = if b.approved {
            Tone::Accent
        } else {
            Tone::Danger
        };
        if i == a.choice {
            one.push(Span::styled(
                format!(" {}  {} ", b.key, b.label),
                theme.badge(Tone::Accent, Tone::OnAccent),
            ));
        } else {
            one.push(Span::styled(format!(" {} ", b.key), theme.bold(key_tone)));
            one.push(Span::styled(
                format!(" {} ", b.label),
                theme.fg(Tone::Strong),
            ));
        }
        if spans.len() > 1 && spans_width(&spans) + spans_width(&one) > inner + PAD.len() {
            lines.push(Line::from(std::mem::replace(
                &mut spans,
                vec![Span::raw(PAD)],
            )));
        }
        spans.extend(one);
        spans.push(Span::raw(BUTTON_GAP));
    }
    lines.push(Line::from(spans));
    lines
}

const BUTTON_GAP: &str = "   ";
