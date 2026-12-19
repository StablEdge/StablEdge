//! `/mobile` 面板（占满对话区，同 F1 帮助）：开关、添加手机、已配对的手机（名称、在线 / 最近在线），
//! 移除前二次确认；配对时一定画二维码（面板里放不下就整屏只画码，再不行提示把窗口放大到多大，
//! 见 [`super::mobile_pair_view`]）。
//! 文案优先复用图形版 `kb:channel.mobile.*`，其余在 `tui:mobile.*`。
//! 宿主能在终端开关总闸时：关着只画「未开启」，开着在设备列表后多一行总闸（[`super::mobile_beta_view`]）。

use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Clear, Paragraph};
use ratatui::Frame;
use serde_json::Value;

use super::mobile_beta_view as beta;
use super::mobile_pair_view::draw_pairing;
use super::mobile_settings_view as settings;
use super::spread;
use crate::app::App;
use crate::i18n::{t, tf};
use crate::mobile::{MobilePanel, MobileState, COPY_LINK_KEY, ROW_PAIR, ROW_SWITCH};
use crate::term::hyperlink::Link;
use crate::text::{truncate, width, wrap_plain};
use crate::theme::{Theme, Tone};
use crate::ui::fill;

/// 文字行缩进。
const PAD: &str = "  ";
/// 设备名一栏多宽（显示格数）。
const NAME_COL: usize = 20;
/// 型号和系统之间。
const KIND_SEP: &str = " · ";

fn styled(text: impl Into<String>, theme: &Theme, tone: Tone) -> Span<'static> {
    Span::styled(text.into(), theme.fg(tone))
}

/// 按宽度折成几行同色文字。
pub(super) fn para(theme: &Theme, text: &str, tone: Tone, w: usize) -> Vec<Line<'static>> {
    wrap_plain(text, w.max(1))
        .into_iter()
        .map(|row| Line::from(styled(row, theme, tone)))
        .collect()
}

/// 底边与提示行用的按键说明（随面板状态换）。
pub fn mobile_hints(
    theme: &Theme,
    panel: &MobilePanel,
    state: &MobileState,
) -> Vec<(String, String)> {
    let pair = |k: &str, d: String| (k.to_owned(), d);
    if state.gate_off_view() {
        return beta::gate_off_hints();
    }
    if panel.confirm_beta_off {
        return beta::confirm_hints();
    }
    if let Some(hints) = settings::confirm_hints(panel) {
        return hints;
    }
    if panel.pairing.is_some() {
        let mut hints = vec![pair("r", t("kb:channel.mobile.refreshQr"))];
        // 终端认 OSC 52 时才有「复制链接」（`App::copy_pairing_link`）。
        if theme.osc_ok() {
            hints.push(pair(COPY_LINK_KEY, t("tui:mobile.qr.copyKey")));
        }
        hints.push(pair("Esc", t("kb:channel.mobile.hideQr")));
        return hints;
    }
    if panel.confirm.is_some() {
        return vec![
            pair("Enter / Y", t("kb:channel.mobile.revokeConfirm")),
            pair("Esc", t("kb:channel.mobile.cancel")),
        ];
    }
    let mut hints = vec![
        pair(theme.glyphs().arrows_ud, t("tui:mobile.hint.select")),
        pair("Enter", t("tui:mobile.hint.open")),
        pair("D", t("kb:channel.mobile.revoke")),
    ];
    hints.extend(settings::key_hints(panel, state));
    hints.push(pair("Esc", t("kb:channel.mobile.close")));
    hints
}

/// 状态栏标记：有手机在线时「手机 1」，否则 `None`（能力位关着也是 `None`）。
pub fn mobile_marker(app: &App) -> Option<Span<'static>> {
    let online = app.mobile.marker()?.to_string();
    Some(styled(
        tf("tui:mobile.marker", &[("online", &online)]),
        &app.theme,
        Tone::Success,
    ))
}

/// 画面板；返回配对链接在屏幕上的位置（画完由主循环补写 OSC 8）。
pub fn mobile_panel(frame: &mut Frame, app: &App, panel: &MobilePanel, body: Rect) -> Vec<Link> {
    let theme = app.theme;
    let state = &app.mobile;
    let area = Rect::new(1, body.y, body.width.saturating_sub(2), body.height);
    let total = state.devices.len().to_string();
    let online = state.online().to_string();
    let hints = mobile_hints(&theme, panel, state);
    let pairs: Vec<(&str, &str)> = hints
        .iter()
        .map(|(k, d)| (k.as_str(), d.as_str()))
        .collect();
    let block = theme
        .bordered(Tone::BorderDim)
        .style(theme.bg(Tone::Surface))
        .title(Span::styled(
            format!(" {} ", t("kb:channel.mobile.panelTitle")),
            theme.bold(Tone::Strong),
        ))
        .title(
            Line::from(styled(
                format!(
                    " {} ",
                    tf(
                        "kb:channel.mobile.cardSummary",
                        &[("total", &total), ("online", &online)]
                    )
                ),
                &theme,
                Tone::Subtle,
            ))
            .right_aligned(),
        )
        .title_bottom(crate::ui::cards::keys_hint(&theme, &pairs));
    let inner = block.inner(area);
    frame.render_widget(Clear, area);
    frame.render_widget(block, area);
    match &panel.pairing {
        _ if state.gate_off_view() => {
            let lines = beta::gate_off_lines(&theme, usize::from(inner.width));
            frame.render_widget(Paragraph::new(lines), inner);
            Vec::new()
        }
        Some(pairing) => {
            // 面板里放不下码时可以整屏只画码；手机确认卡开着时不盖住它。
            let screen = (!state.card_open()).then(|| frame.area());
            draw_pairing(frame, &theme, pairing, inner, screen)
        }
        None => {
            let (lines, focus) = list_lines(&theme, state, panel, usize::from(inner.width));
            let h = usize::from(inner.height);
            let skip = (focus + 2)
                .saturating_sub(h)
                .min(lines.len().saturating_sub(h));
            frame.render_widget(Paragraph::new(lines[skip..].to_vec()), inner);
            Vec::new()
        }
    }
}

/// 开关、添加手机、设备列表；返回各行和光标所在项的最后一行。
fn list_lines(
    theme: &Theme,
    state: &MobileState,
    panel: &MobilePanel,
    w: usize,
) -> (Vec<Line<'static>>, usize) {
    let g = theme.glyphs();
    let mut lines = vec![Line::default()];
    // 中转一行在最上面（不占光标行，R 切换）。
    lines.extend(settings::relay_lines(theme, state, panel, w));
    let mut focus = 0;
    let row = |i: usize, left: Vec<Span<'static>>, right: Vec<Span<'static>>| {
        let here = panel.cursor == i;
        let mut spans = vec![styled(if here { g.bar } else { " " }, theme, Tone::Accent)];
        spans.extend(left);
        let line = spread(spans, right, w);
        if here {
            fill(line, w, theme.selected())
        } else {
            line
        }
    };
    let mark = if state.enabled {
        g.check_on
    } else {
        g.check_off
    };
    lines.push(row(
        ROW_SWITCH,
        vec![
            Span::raw(" "),
            styled(mark, theme, Tone::Accent),
            Span::raw(" "),
            Span::styled(t("kb:channel.mobile.enabled"), theme.bold(Tone::Strong)),
        ],
        Vec::new(),
    ));
    lines.extend(note(
        theme,
        &t("kb:channel.mobile.enabledHint"),
        Tone::Subtle,
        w,
    ));
    if panel.cursor == ROW_SWITCH {
        focus = lines.len() - 1;
    }
    lines.push(row(
        ROW_PAIR,
        vec![
            Span::raw(" "),
            styled("+", theme, Tone::Accent),
            Span::raw(" "),
            Span::styled(t("kb:channel.mobile.addPhone"), theme.bold(Tone::Accent)),
        ],
        Vec::new(),
    ));
    if panel.cursor == ROW_PAIR {
        focus = lines.len() - 1;
    }
    lines.push(Line::default());
    lines.push(Line::from(vec![
        Span::raw(PAD),
        Span::styled(t("kb:channel.mobile.devices"), theme.bold(Tone::Muted)),
    ]));
    if state.devices.is_empty() {
        lines.extend(note(theme, &t("kb:channel.mobile.empty"), Tone::Subtle, w));
    }
    for (i, device) in state.devices.iter().enumerate() {
        let index = ROW_PAIR + 1 + i;
        let name = truncate(&device.name, NAME_COL);
        let kind = [device.model.as_str(), device.os.as_str()]
            .iter()
            .filter(|s| !s.is_empty())
            .copied()
            .collect::<Vec<_>>()
            .join(KIND_SEP);
        let right = if device.online {
            vec![
                styled(g.dot, theme, Tone::Success),
                Span::raw(" "),
                styled(t("kb:channel.mobile.statusOnline"), theme, Tone::Success),
                Span::raw(" "),
            ]
        } else {
            let seen = crate::clock::updated(&Value::from(device.last_seen_at));
            let text = if device.last_seen_at > 0 && !seen.is_empty() {
                tf("kb:channel.mobile.lastSeen", &[("time", &seen)])
            } else {
                t("kb:channel.mobile.statusOffline")
            };
            vec![styled(text, theme, Tone::Subtle), Span::raw(" ")]
        };
        let pad = " ".repeat(NAME_COL.saturating_sub(width(&name)) + 2);
        lines.push(row(
            index,
            vec![
                Span::raw(" "),
                Span::styled(format!("{name}{pad}"), theme.bold(Tone::Strong)),
                styled(kind, theme, Tone::Muted),
            ],
            right,
        ));
        lines.extend(settings::device_lines(theme, state, panel, device, w));
        if panel.confirm.as_deref() == Some(device.id.as_str()) {
            lines.extend(confirm_lines(theme, &device.name, w));
        }
        if panel.cursor == index {
            focus = lines.len() - 1;
        }
    }
    if let Some(index) = MobilePanel::beta_row(state) {
        lines.push(Line::default());
        lines.push(row(
            index,
            vec![
                Span::raw(" "),
                styled(g.check_on, theme, Tone::Accent),
                Span::raw(" "),
                Span::styled(t(beta::ROW), theme.bold(Tone::Strong)),
            ],
            Vec::new(),
        ));
        lines.extend(beta::row_hint(theme, w));
        if panel.confirm_beta_off {
            lines.extend(beta::confirm_lines(theme, w));
        }
        if panel.cursor == index {
            focus = lines.len() - 1;
        }
    }
    (lines, focus)
}

/// 缩进两级、按宽度折行的说明。
pub(super) fn note(theme: &Theme, text: &str, tone: Tone, w: usize) -> Vec<Line<'static>> {
    let indent = PAD.repeat(2);
    wrap_plain(text, w.saturating_sub(width(&indent)).max(1))
        .into_iter()
        .map(|row| Line::from(styled(format!("{indent}{row}"), theme, tone)))
        .collect()
}

/// 移除前的确认（同图形版的确认框：标题、说明、确认 / 取消）。
fn confirm_lines(theme: &Theme, name: &str, w: usize) -> Vec<Line<'static>> {
    let title = tf("kb:channel.mobile.revokeTitle", &[("name", name)]);
    let mut out = vec![Line::from(vec![
        Span::raw(PAD.repeat(2)),
        Span::styled(title, theme.bold(Tone::Warning)),
    ])];
    out.extend(note(
        theme,
        &t("kb:channel.mobile.revokeBody"),
        Tone::Muted,
        w,
    ));
    out.push(Line::from(vec![
        Span::raw(PAD.repeat(2)),
        Span::styled("Enter / Y ", theme.bold(Tone::Danger)),
        styled(t("kb:channel.mobile.revokeConfirm"), theme, Tone::Danger),
        Span::raw("   "),
        Span::styled("Esc ", theme.bold(Tone::Muted)),
        styled(t("kb:channel.mobile.cancel"), theme, Tone::Subtle),
    ]));
    out
}
