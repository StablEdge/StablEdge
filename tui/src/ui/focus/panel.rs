//! 专注浮层（停靠在输入框上方的卡片，草案「客户端交互」）：
//! 选目标（终端勾选、「选择屏幕 / 窗口…」、已选的混合列表）和写工作要求两步。
//! 数据和状态机在 `focus::panel`，按键在 `app::focus_keys`。

use ratatui::layout::{Position, Rect};
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::Frame;

use super::super::cards::{body_skip, Card};
use super::super::{fill, spans_width, spinner};
use super::wrap_editor;
use crate::app::App;
use crate::focus::panel::{Entry, Row};
use crate::focus::text::{join_names, kind_text, notice_text, visual_reason_text};
use crate::focus::{Panel, PanelMode, Stage};
use crate::i18n::{t, tf};
use crate::protocol::focus::{KEY_TERMINAL, OWNER_AGENT, REQUIREMENT_MAX};
use crate::text::{truncate, width, wrap_plain};
use crate::theme::{Theme, Tone};

/// 工作要求最多露几行（超出时跟着光标滚）。
const REQUIREMENT_ROWS: usize = 6;
/// 输入框为空时占位说明最多露几行。
const PLACEHOLDER_ROWS: usize = 3;
/// 工作要求每行前的缩进。
const EDIT_INDENT: &str = "   ";

/// 浮层卡片和（写工作要求时）光标在卡片正文里的（行，列）。
pub fn panel_card(app: &App, panel: &Panel, w: u16) -> (Card, Option<(usize, u16)>) {
    let theme = app.theme;
    // 卡片里一行的宽度：框线两格，右边再留一格。
    let line_w = usize::from(w).saturating_sub(3);
    let (body, focus, cursor) = match panel.stage {
        Stage::Select => {
            let (body, focus) = select_body(app, panel, line_w);
            (body, focus, None)
        }
        Stage::Requirement => {
            let (body, cursor) = requirement_body(&theme, panel, line_w);
            (body, cursor.map(|c| c.0), cursor)
        }
    };
    let title = match (panel.stage, panel.mode) {
        (Stage::Requirement, _) => t("chat:focus.bar.start"),
        (Stage::Select, PanelMode::Start) => t("chat:focus.bar.empty"),
        (Stage::Select, PanelMode::Add) => t("tui:focus.panel.addTitle"),
    };
    let count = panel.chosen.len().to_string();
    let selected = tf("tui:focus.panel.selected", &[("count", count.as_str())]);
    let card = Card {
        tone: Tone::Border,
        title: Line::from(Span::styled(format!(" {title} "), theme.bold(Tone::Strong))),
        right: Line::from(Span::styled(
            format!(" {selected} "),
            theme.fg(Tone::Accent),
        )),
        bottom: Line::default(),
        body,
        bg: Some(Tone::Surface),
        focus,
    };
    (card, cursor)
}

/// 卡片画完后把终端光标放进工作要求里（被滚出框时不放）。
pub fn place_cursor(frame: &mut Frame, card: &Card, (row, col): (usize, u16), rect: Rect) {
    let h = usize::from(rect.height.saturating_sub(2));
    let skip = body_skip(card, h);
    if row < skip || row >= skip + h {
        return;
    }
    let x = (rect.x + 1 + col).min(rect.right().saturating_sub(2));
    let y = rect.y + 1 + (row - skip) as u16;
    frame.set_cursor_position(Position::new(x, y));
}

fn text(s: impl Into<String>, style: Style) -> Span<'static> {
    Span::styled(s.into(), style)
}

/// 左右两段凑满一行。
fn spread(mut left: Vec<Span<'static>>, right: Vec<Span<'static>>, w: usize) -> Line<'static> {
    let gap = w.saturating_sub(spans_width(&left) + spans_width(&right));
    left.push(Span::raw(" ".repeat(gap)));
    left.extend(right);
    Line::from(left)
}

/// 一行能选的项：光标条 + 前缀 + 名字（按剩下的宽度截）+ 尾巴，右边一段；光标行铺选中底色。
fn item_line(
    theme: &Theme,
    here: bool,
    prefix: Vec<Span<'static>>,
    label: (&str, Style),
    tail: Vec<Span<'static>>,
    right: Vec<Span<'static>>,
    w: usize,
) -> Line<'static> {
    let g = theme.glyphs();
    let mut left = vec![text(if here { g.bar } else { " " }, theme.fg(Tone::Accent))];
    left.extend(prefix);
    let fixed = spans_width(&left) + spans_width(&tail) + spans_width(&right) + 1;
    left.push(text(truncate(label.0, w.saturating_sub(fixed)), label.1));
    left.extend(tail);
    let line = spread(left, right, w);
    if here {
        fill(line, w, theme.selected())
    } else {
        line
    }
}

fn select_body(app: &App, panel: &Panel, w: usize) -> (Vec<Line<'static>>, Option<usize>) {
    let theme = app.theme;
    let g = theme.glyphs();
    let mut body = Vec::new();
    let mut focus = None;
    let current = panel.current();
    let terminals_on = app.focus.caps.as_ref().is_some_and(|c| c.terminals);
    if terminals_on {
        let max = panel.max_terminals.to_string();
        body.push(spread(
            vec![text(
                format!(" {}", t("chat:focus.picker.terminals")),
                theme.bold(Tone::Muted),
            )],
            vec![text(
                tf("tui:focus.panel.terminalLimit", &[("max", max.as_str())]),
                theme.fg(Tone::Subtle),
            )],
            w,
        ));
        if let Some(error) = &panel.terminals_error {
            let msg = tf(
                "tui:focus.panel.terminalsFailed",
                &[("error", error.as_str())],
            );
            body.push(Line::from(text(
                format!("   {msg}"),
                theme.fg(Tone::Warning),
            )));
        } else if panel.terminals.is_empty() {
            for row in wrap_plain(&t("tui:focus.panel.noTerminals"), w.saturating_sub(3)) {
                body.push(Line::from(text(
                    format!("   {row}"),
                    theme.fg(Tone::Subtle),
                )));
            }
        }
        for (i, item) in panel.terminals.iter().enumerate() {
            let here = current == Some(Row::Terminal(i));
            if here {
                focus = Some(body.len());
            }
            let key = format!("{KEY_TERMINAL}{}", item.shell_id);
            let watched = panel.is_watched(&key);
            let on = watched || panel.is_chosen(&key);
            let check = if on { g.check_on } else { g.check_off };
            let check_tone = if watched { Tone::Subtle } else { Tone::Accent };
            let mut right = Vec::new();
            if watched {
                right.push(text(t("tui:focus.panel.watched"), theme.fg(Tone::Subtle)));
            } else if item.owner == OWNER_AGENT {
                let mark = t("chat:focus.terminal.agentOwned");
                right.push(text(mark, theme.fg(Tone::Subtle)));
            }
            let prefix = vec![text(format!(" {check} "), theme.fg(check_tone))];
            let label = (item.label.as_str(), theme.fg(Tone::Strong));
            body.push(item_line(&theme, here, prefix, label, Vec::new(), right, w));
        }
        body.push(Line::default());
    }
    if panel.visual {
        let here = current == Some(Row::Pick);
        if here {
            focus = Some(body.len());
        }
        let prefix = vec![text(format!(" {} ", g.expand), theme.fg(Tone::Accent))];
        let label = t("tui:focus.panel.pickRow");
        let label = (label.as_str(), theme.bold(Tone::Accent));
        body.push(item_line(
            &theme,
            here,
            prefix,
            label,
            Vec::new(),
            Vec::new(),
            w,
        ));
        if panel.picking {
            let waiting = format!("   {} {}", spinner(&theme), t("tui:focus.panel.waiting"));
            let stop = format!("Esc {}", t("tui:focus.keys.stopWaiting"));
            body.push(spread(
                vec![text(truncate(&waiting, w), theme.fg(Tone::Muted))],
                vec![text(stop, theme.fg(Tone::Subtle))],
                w,
            ));
        }
    } else if let Some(reason) = &panel.visual_reason {
        let msg = visual_reason_text(reason);
        body.push(Line::from(text(format!(" {msg}"), theme.fg(Tone::Subtle))));
    }
    body.push(Line::default());
    chosen_rows(app, panel, w, &mut body, &mut focus);
    if let Some(notice) = panel.notice {
        let msg = notice_text(notice, panel);
        body.push(Line::from(text(
            format!(" {} {msg}", g.warn),
            theme.fg(Tone::Warning),
        )));
    }
    (body, focus)
}

/// 已选的终端和屏幕 / 窗口，混在一个列表里，每项可移除。
fn chosen_rows(
    app: &App,
    panel: &Panel,
    w: usize,
    body: &mut Vec<Line<'static>>,
    focus: &mut Option<usize>,
) {
    let theme = app.theme;
    let current = panel.current();
    body.push(Line::from(text(
        format!(" {}", t("tui:focus.panel.chosenTitle")),
        theme.bold(Tone::Muted),
    )));
    if panel.chosen.is_empty() {
        let msg = t("tui:focus.panel.noneSelected");
        body.push(Line::from(text(
            format!("   {msg}"),
            theme.fg(Tone::Subtle),
        )));
        return;
    }
    for (i, entry) in panel.chosen.iter().enumerate() {
        let here = current == Some(Row::Chosen(i));
        if here {
            *focus = Some(body.len());
        }
        let prefix = vec![text(
            format!(" [{}] ", kind_text(entry.kind())),
            theme.fg(Tone::Subtle),
        )];
        let mut tail = Vec::new();
        if let Entry::Visual { target, regions } = entry {
            if target.minimized {
                let mark = t("chat:focus.picker.minimized");
                tail.push(text(format!("  {mark}"), theme.fg(Tone::Warning)));
            }
            if regions.as_ref().is_some_and(regions_set) {
                let mark = t("tui:focus.bar.regionsShort");
                tail.push(text(format!("  {mark}"), theme.fg(Tone::Subtle)));
            }
        }
        let right = if here {
            let remove = t("chat:focus.bar.removeTarget");
            vec![text(format!("Del {remove}"), theme.fg(Tone::Subtle))]
        } else {
            Vec::new()
        };
        let label = (entry.label(), theme.fg(Tone::Strong));
        body.push(item_line(&theme, here, prefix, label, tail, right, w));
    }
}

/// 屏蔽 / 裁切有没有内容（`{}`、空数组、`null` 都算没设）。
fn regions_set(v: &serde_json::Value) -> bool {
    match v {
        serde_json::Value::Object(map) => map.values().any(regions_set),
        serde_json::Value::Array(items) => !items.is_empty(),
        serde_json::Value::Null => false,
        _ => true,
    }
}

fn requirement_body(
    theme: &Theme,
    panel: &Panel,
    w: usize,
) -> (Vec<Line<'static>>, Option<(usize, u16)>) {
    let names: Vec<String> = panel.chosen.iter().map(|e| e.label().to_owned()).collect();
    let targets = tf(
        "tui:focus.panel.targets",
        &[("names", join_names(&names).as_str())],
    );
    let len = panel.requirement_len();
    let counter_tone = if len >= REQUIREMENT_MAX {
        Tone::Warning
    } else {
        Tone::Subtle
    };
    let mut body = vec![
        Line::from(text(
            format!(" {}", truncate(&targets, w.saturating_sub(1))),
            theme.fg(Tone::Muted),
        )),
        Line::default(),
        spread(
            vec![text(
                format!(" {}", t("tui:focus.panel.requirement")),
                theme.bold(Tone::Muted),
            )],
            vec![text(
                format!("{len} / {REQUIREMENT_MAX}"),
                theme.fg(counter_tone),
            )],
            w,
        ),
    ];
    let indent = width(EDIT_INDENT);
    let max = w.saturating_sub(indent + 1).max(1);
    let subtle = theme.fg(Tone::Subtle);
    let cursor = if panel.requirement.is_empty() {
        let at = (body.len(), indent as u16);
        let placeholder = wrap_plain(&t("chat:focus.composer.placeholder"), max);
        for row in placeholder.into_iter().take(PLACEHOLDER_ROWS) {
            body.push(Line::from(text(format!("{EDIT_INDENT}{row}"), subtle)));
        }
        at
    } else {
        let (rows, (row, col)) = wrap_editor(&panel.requirement, max);
        let skip = (row + 1).saturating_sub(REQUIREMENT_ROWS);
        let at = (body.len() + row - skip, (indent + col) as u16);
        let strong = theme.fg(Tone::Strong);
        for line in rows.into_iter().skip(skip).take(REQUIREMENT_ROWS) {
            body.push(Line::from(text(format!("{EDIT_INDENT}{line}"), strong)));
        }
        at
    };
    if let Some(notice) = panel.notice {
        let msg = notice_text(notice, panel);
        let warn = theme.glyphs().warn;
        body.push(Line::from(text(
            format!(" {warn} {msg}"),
            theme.fg(Tone::Warning),
        )));
    }
    (body, Some(cursor))
}
