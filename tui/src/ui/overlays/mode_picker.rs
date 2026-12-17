//! `/mode` 浮层：四种会话模式，带说明（文案复用图形版 `chat:mode.*`），停靠在输入框上方。

use ratatui::text::{Line, Span};

use super::spread;
use crate::app::{App, ModePicker};
use crate::i18n::{t, tf};
use crate::mode::Mode;
use crate::text::{truncate, width};
use crate::theme::Tone;
use crate::ui::cards::{keys_hint, Card};
use crate::ui::composer::{MODE_KEY, MODE_PICK_KEYS};
use crate::ui::fill;

/// 名字一栏至少多宽（按显示宽度取最长的名字，再不少于这么多）。
const MIN_NAME_COL: usize = 14;
/// 名字和说明之间空几格。
const GAP: usize = 2;
/// 序号那一段：`▌1  `。
const NUMBER_W: usize = 4;

pub fn mode_card(app: &App, picker: &ModePicker, w: u16) -> Card {
    let theme = app.theme;
    let g = theme.glyphs();
    let inner = usize::from(w).saturating_sub(4);
    let current = app.current_mode();
    let labels: Vec<String> = Mode::ALL.iter().map(|m| m.label()).collect();
    let name_col = labels
        .iter()
        .map(|l| width(l))
        .max()
        .unwrap_or_default()
        .max(MIN_NAME_COL);
    let mut body = Vec::with_capacity(Mode::ALL.len());
    let mut focus = None;
    for (i, mode) in Mode::ALL.iter().enumerate() {
        let here = i == picker.cursor;
        if here {
            focus = Some(body.len());
        }
        let label = &labels[i];
        let mark = if *mode == current { g.ok } else { " " };
        let room = inner.saturating_sub(NUMBER_W + name_col + GAP + width(mark) + 2);
        let left = vec![
            Span::styled(if here { g.bar } else { " " }, theme.fg(Tone::Accent)),
            Span::styled(format!("{}  ", i + 1), theme.fg(Tone::Accent)),
            Span::styled(
                format!(
                    "{label}{}",
                    " ".repeat(name_col.saturating_sub(width(label)) + GAP)
                ),
                theme.bold(Tone::Strong),
            ),
            Span::styled(truncate(&mode.desc(), room), theme.fg(Tone::Muted)),
        ];
        let right = vec![Span::styled(format!("{mark} "), theme.fg(Tone::Success))];
        let line = spread(left, right, inner + 1);
        body.push(if here {
            fill(line, inner + 1, theme.selected())
        } else {
            line
        });
    }
    let current_label = current.label();
    let hint = [
        t("tui:mode.picker.select"),
        t("tui:mode.picker.pick"),
        t("tui:mode.picker.apply"),
        t("tui:mode.picker.close"),
        t("tui:mode.picker.next"),
    ];
    let bottom = keys_hint(
        &theme,
        &[
            (g.arrows_ud, hint[0].as_str()),
            (MODE_PICK_KEYS, hint[1].as_str()),
            ("Enter", hint[2].as_str()),
            ("Esc", hint[3].as_str()),
            (MODE_KEY, hint[4].as_str()),
        ],
    );
    Card {
        tone: Tone::BorderDim,
        title: Line::from(Span::styled(
            format!(" {} ", t("tui:mode.picker.title")),
            theme.bold(Tone::Strong),
        )),
        right: Line::from(Span::styled(
            format!(
                " {} ",
                tf("tui:mode.picker.current", &[("mode", &current_label)])
            ),
            theme.fg(Tone::Subtle),
        )),
        bottom,
        body,
        bg: Some(Tone::Surface),
        focus,
    }
}
