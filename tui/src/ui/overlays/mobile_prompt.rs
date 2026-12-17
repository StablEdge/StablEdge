//! 手机配对确认卡（停靠在输入框上方，盖在任何浮层之上）：设备名、型号 / 系统、地址与来源
//! （局域网 / 中转），说明，「拒绝」「允许」两个按钮（默认选中拒绝），右上角倒计时。
//! 文案复用图形版确认框 `kb:channel.mobile.pairPrompt.*`，终端特有的在 `tui:mobile.pairPrompt.*`。

use ratatui::text::{Line, Span};

use super::mobile_panel::para;
use crate::app::App;
use crate::i18n::{t, tf};
use crate::mobile::{now_ms, PairPrompt};
use crate::theme::{Theme, Tone};
use crate::ui::cards::{keys_hint, Card};

/// 文字行缩进。
const PAD: &str = "  ";
/// 型号、系统、地址之间。
const DETAIL_SEP: &str = " · ";
const BUTTON_GAP: &str = "   ";
/// 两个按钮的快捷键（同按键说明）。
const REJECT_KEY: &str = "N";
const ALLOW_KEY: &str = "Y";

/// 底边与提示行的按键说明。
pub fn pair_prompt_hints(theme: &Theme) -> Vec<(String, String)> {
    vec![
        (
            theme.glyphs().arrows_lr.to_owned(),
            t("tui:mobile.pairPrompt.hint.select"),
        ),
        ("Enter".to_owned(), t("tui:mobile.pairPrompt.hint.confirm")),
        (
            ALLOW_KEY.to_owned(),
            t("kb:channel.mobile.pairPrompt.allow"),
        ),
        (
            format!("{REJECT_KEY} / Esc"),
            t("kb:channel.mobile.pairPrompt.reject"),
        ),
    ]
}

fn padded(spans: Vec<Span<'static>>) -> Line<'static> {
    let mut all = vec![Span::raw(PAD)];
    all.extend(spans);
    Line::from(all)
}

fn button(
    theme: &Theme,
    key: &str,
    label: String,
    selected: bool,
    tone: Tone,
) -> Vec<Span<'static>> {
    if selected {
        vec![Span::styled(
            format!(" {key}  {label} "),
            theme.badge(Tone::Accent, Tone::OnAccent),
        )]
    } else {
        vec![
            Span::styled(format!(" {key} "), theme.bold(tone)),
            Span::styled(format!(" {label} "), theme.fg(Tone::Strong)),
        ]
    }
}

/// 设备那几行：名字（加型号 · 系统），地址 · 来源。
fn device_lines(theme: &Theme, prompt: &PairPrompt) -> Vec<Line<'static>> {
    let mut first = vec![Span::styled(prompt.name.clone(), theme.bold(Tone::Strong))];
    let detail: Vec<&str> = [prompt.model.as_str(), prompt.os.as_str()]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect();
    if !detail.is_empty() {
        first.push(Span::styled(
            format!("{DETAIL_SEP}{}", detail.join(DETAIL_SEP)),
            theme.fg(Tone::Muted),
        ));
    }
    let via = t(if prompt.relay {
        "kb:channel.mobile.pairPrompt.viaRelay"
    } else {
        "tui:mobile.pairPrompt.viaLan"
    });
    let mut second = Vec::new();
    if !prompt.address.is_empty() {
        second.push(Span::styled(prompt.address.clone(), theme.fg(Tone::Muted)));
        second.push(Span::styled(DETAIL_SEP, theme.fg(Tone::Subtle)));
    }
    second.push(Span::styled(
        via,
        theme.fg(if prompt.relay {
            Tone::Warning
        } else {
            Tone::Muted
        }),
    ));
    vec![padded(first), padded(second)]
}

/// 卡片本体。`w` 是卡片外宽。
pub fn pair_prompt_card(app: &App, prompt: &PairPrompt, w: u16) -> Card {
    let theme = app.theme;
    let inner = usize::from(w).saturating_sub(2 + PAD.len() * 2);
    let mut body = vec![Line::default()];
    body.extend(device_lines(&theme, prompt));
    body.push(Line::default());
    for line in para(
        &theme,
        &t("kb:channel.mobile.pairPrompt.body"),
        Tone::Muted,
        inner,
    ) {
        body.push(padded(line.spans));
    }
    body.push(Line::default());
    let mut buttons = button(
        &theme,
        REJECT_KEY,
        t("kb:channel.mobile.pairPrompt.reject"),
        !prompt.allow_selected,
        Tone::Danger,
    );
    buttons.push(Span::raw(BUTTON_GAP));
    buttons.extend(button(
        &theme,
        ALLOW_KEY,
        t("kb:channel.mobile.pairPrompt.allow"),
        prompt.allow_selected,
        Tone::Accent,
    ));
    body.push(padded(buttons));
    let seconds = prompt.remaining_secs(now_ms()).to_string();
    let hints = pair_prompt_hints(&theme);
    let pairs: Vec<(&str, &str)> = hints
        .iter()
        .map(|(k, d)| (k.as_str(), d.as_str()))
        .collect();
    Card {
        tone: Tone::Warning,
        title: Line::from(Span::styled(
            format!(
                " {} {} ",
                theme.glyphs().warn,
                t("kb:channel.mobile.pairPrompt.title")
            ),
            theme.badge(Tone::Warning, Tone::OnWarning),
        )),
        right: Line::from(Span::styled(
            format!(
                " {} ",
                tf(
                    "kb:channel.mobile.pairPrompt.countdown",
                    &[("seconds", &seconds)]
                )
            ),
            theme.fg(Tone::Warning),
        )),
        bottom: keys_hint(&theme, &pairs),
        body,
        bg: Some(Tone::Surface),
        focus: None,
    }
}
