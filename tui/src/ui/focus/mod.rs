//! 专注的画面（草案「客户端交互」）：输入框上方的专注条、`/focus` 列表、F1 帮助里的几行、
//! 提示行按键。浮层在 [`panel`]。文案全走语言键，排版按显示宽度。

mod panel;
pub use panel::{panel_card, place_cursor};

use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui::Frame;
use unicode_width::UnicodeWidthChar;

use super::{spans_width, spinner};
use crate::app::App;
use crate::editor::{Editor, Item};
use crate::focus::bar::{bar_text, layout, Seg};
use crate::focus::text::{clock_of, kind_text, lost_text, now_ms};
use crate::focus::{Panel, PickPurpose, Stage};
use crate::i18n::{t, tf};
use crate::protocol::focus::FocusStatus;
use crate::text::{one_line, width};
use crate::theme::{Theme, Tone};

/// `/focus` 列表里工作要求最多露几格。
const REQUIREMENT_PREVIEW: usize = 120;

fn seg_style(theme: &Theme, seg: Seg) -> Style {
    match seg {
        Seg::Badge => theme.bold(Tone::Accent),
        Seg::Sep => theme.fg(Tone::BorderDim),
        Seg::Time | Seg::Index => theme.fg(Tone::Muted),
        Seg::Warn | Seg::Lost => theme.fg(Tone::Warning),
        Seg::Target => theme.fg(Tone::Strong),
        Seg::Mark | Seg::More | Seg::Hint => theme.fg(Tone::Subtle),
    }
}

/// 专注条占几行（不在专注时不占）。
pub fn bar_height(app: &App) -> u16 {
    u16::from(app.focus.is_active())
}

/// 在等 `/focus edit` 的小窗（专注条右端换成等待说明）。
fn editing(app: &App) -> bool {
    matches!(&app.focus.pick, Some(p) if p.purpose != PickPurpose::Panel)
}

/// 专注条：`专注中 · 15:03 起 · 1 pwsh · 2 微信 已屏蔽/裁切 · +3      Esc 或 /focus stop 结束`。
pub fn bar(frame: &mut Frame, app: &App, area: Rect) {
    let Some(status) = app.focus.status.as_ref().filter(|s| s.active) else {
        return;
    };
    let theme = app.theme;
    let hint = if editing(app) {
        format!("{} {}", spinner(&theme), t("tui:focus.bar.waitingEdit"))
    } else {
        t("tui:focus.bar.stopHint")
    };
    let text = bar_text(status, now_ms(), hint);
    let w = usize::from(area.width);
    let (left, hint) = layout(&text, w);
    let mut spans: Vec<Span<'static>> = left
        .into_iter()
        .map(|p| Span::styled(p.text, seg_style(&theme, p.seg)))
        .collect();
    if let Some(hint) = hint {
        let gap = w.saturating_sub(spans_width(&spans) + width(&hint.text));
        spans.push(Span::raw(" ".repeat(gap)));
        spans.push(Span::styled(hint.text, seg_style(&theme, Seg::Hint)));
    }
    frame.render_widget(Paragraph::new(Line::from(spans)), area);
}

/// 专注中的 `/focus`：开始时间、本小时自动轮数、工作要求、带序号的目标、子命令用法。
pub fn status_lines(theme: &Theme, status: &FocusStatus) -> Vec<Line<'static>> {
    let g = theme.glyphs();
    let time = clock_of(status.started_at_ms);
    let turns = status.turns_this_hour.to_string();
    let head = tf(
        "tui:focus.list.head",
        &[("time", time.as_str()), ("turns", turns.as_str())],
    );
    let requirement = if status.requirement.trim().is_empty() {
        t("chat:focus.bar.noPrompt")
    } else {
        let text = one_line(&status.requirement, REQUIREMENT_PREVIEW);
        tf("chat:focus.bar.prompt", &[("text", text.as_str())])
    };
    let mut lines = vec![
        Line::from(Span::styled(head, theme.bold(Tone::Strong))),
        Line::from(Span::styled(requirement, theme.fg(Tone::Muted))),
    ];
    for (i, w) in status.watches.iter().enumerate() {
        let mut spans = vec![
            Span::styled(format!("{:>3}  ", i + 1), theme.fg(Tone::Accent)),
            Span::styled(format!("{}  ", kind_text(&w.kind)), theme.fg(Tone::Subtle)),
            Span::styled(w.label.clone(), theme.fg(Tone::Strong)),
        ];
        if w.regions_set {
            let mark = t("chat:focus.bar.regionsSet");
            spans.push(Span::styled(format!("  {mark}"), theme.fg(Tone::Subtle)));
        }
        if w.is_lost() {
            let lost = lost_text(w.lost.as_deref());
            spans.push(Span::styled(
                format!("  {} {lost}", g.warn),
                theme.fg(Tone::Warning),
            ));
        }
        lines.push(Line::from(spans));
    }
    lines.push(Line::from(Span::styled(
        t("tui:focus.list.usage"),
        theme.fg(Tone::Subtle),
    )));
    lines
}

/// 浮层开着时提示行的按键（键名、说明）。
pub fn hint_pairs(app: &App, panel: &Panel) -> Vec<(String, String)> {
    let g = app.theme.glyphs();
    let pair = |k: &str, key: &str| (k.to_owned(), t(key));
    if panel.stage == Stage::Requirement {
        return vec![
            pair("Enter", "chat:focus.bar.start"),
            pair("Ctrl+J", "tui:focus.keys.newline"),
            pair("Esc", "tui:focus.keys.back"),
        ];
    }
    if panel.picking {
        return vec![pair("Esc", "tui:focus.keys.stopWaiting")];
    }
    vec![
        pair(g.arrows_ud, "tui:focus.keys.move"),
        (t("tui:focus.keys.space"), t("tui:focus.keys.toggle")),
        pair("Enter", "tui:focus.keys.confirm"),
        pair("Del", "chat:focus.bar.removeTarget"),
        pair("Ctrl+R", "tui:focus.keys.reload"),
        pair("Esc", "chat:focus.history.close"),
    ]
}

/// F1 帮助里「快捷键」栏的专注几行；`key_col` 是键名一栏的宽度。
pub fn help_lines(theme: &Theme, key_col: usize) -> Vec<Line<'static>> {
    let rows = [
        ("/focus".to_owned(), t("tui:focus.command.desc")),
        (t("tui:focus.keys.space"), t("tui:focus.help.space")),
        ("Esc Esc".to_owned(), t("tui:focus.help.esc")),
    ];
    let mut lines = vec![
        Line::default(),
        Line::from(Span::styled(
            format!(" {}", t("chat:mode.focus.label")),
            theme.bold(Tone::Muted),
        )),
    ];
    for (k, d) in rows {
        let pad = key_col.saturating_sub(width(&k));
        lines.push(Line::from(vec![
            Span::styled(format!("  {k}{}", " ".repeat(pad)), theme.bold(Tone::Muted)),
            Span::styled(d, theme.fg(Tone::Strong)),
        ]));
    }
    lines
}

/// 按显示宽度把工作要求折成行，并算出光标在第几行第几格。
fn wrap_editor(editor: &Editor, max: usize) -> (Vec<String>, (usize, usize)) {
    let mut rows = vec![String::new()];
    let mut col = 0usize;
    let mut cursor = None;
    for (i, item) in editor.items.iter().enumerate() {
        let ch = match item {
            Item::Char(c) => *c,
            // 工作要求里不会有能力标签；万一有，当成一个空格。
            Item::Chip(_) => ' ',
        };
        if i == editor.cursor {
            cursor = Some((rows.len() - 1, col));
        }
        if ch == '\n' {
            rows.push(String::new());
            col = 0;
            continue;
        }
        let cw = ch.width().unwrap_or(0);
        if col + cw > max && col > 0 {
            rows.push(String::new());
            col = 0;
            if i == editor.cursor {
                cursor = Some((rows.len() - 1, 0));
            }
        }
        if let Some(row) = rows.last_mut() {
            row.push(ch);
        }
        col += cw;
    }
    let cursor = cursor.unwrap_or_else(|| {
        if col >= max {
            rows.push(String::new());
            col = 0;
        }
        (rows.len() - 1, col)
    });
    (rows, cursor)
}
