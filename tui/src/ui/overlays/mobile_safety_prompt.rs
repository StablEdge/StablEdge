//! 安全公钥确认卡（停靠在输入框上方，排在手机配对确认卡之后）：设备名 · 型号、**完整指纹**
//! （按宽度折行，一个字也不截）、说明、「同意」「拒绝」两个按键，右上角倒计时和排队张数。
//! 只认 Y / N / Esc（见 `crate::mobile::safety_key`）。

use ratatui::text::{Line, Span};

use super::mobile_panel::para;
use crate::app::App;
use crate::i18n::{t, tf};
use crate::mobile::{now_ms, SafetyKeyPrompt};
use crate::theme::{Theme, Tone};
use crate::ui::cards::{keys_hint, Card};

/// 文案键（`tui.json` 的 `mobile` 组）。
const TITLE: &str = "tui:mobile.safetyKey.title";
const BODY: &str = "tui:mobile.safetyKey.body";
const FINGERPRINT: &str = "tui:mobile.safetyKey.fingerprint";
const ALLOW: &str = "tui:mobile.safetyKey.allow";
const REJECT: &str = "tui:mobile.safetyKey.reject";
const COUNTDOWN: &str = "tui:mobile.safetyKey.countdown";
const QUEUED: &str = "tui:mobile.safetyKey.queued";
/// 文字行缩进、型号之前、两个按键之间。
const PAD: &str = "  ";
const DETAIL_SEP: &str = " · ";
const BUTTON_GAP: &str = "   ";
/// 按键名。
const ALLOW_KEY: &str = "Y";
const REJECT_KEYS: &str = "N / Esc";

/// 底边与提示行的按键说明。
pub fn safety_key_hints() -> Vec<(String, String)> {
    vec![
        (ALLOW_KEY.to_owned(), t(ALLOW)),
        (REJECT_KEYS.to_owned(), t(REJECT)),
    ]
}

fn padded(spans: Vec<Span<'static>>) -> Line<'static> {
    let mut all = vec![Span::raw(PAD)];
    all.extend(spans);
    Line::from(all)
}

fn button(theme: &Theme, key: &str, label: String, tone: Tone) -> Vec<Span<'static>> {
    vec![
        Span::styled(format!(" {key} "), theme.bold(tone)),
        Span::styled(format!(" {label} "), theme.fg(Tone::Strong)),
    ]
}

/// 卡片本体。`w` 是卡片外宽。
pub fn safety_key_card(app: &App, prompt: &SafetyKeyPrompt, w: u16) -> Card {
    let theme = app.theme;
    let inner = usize::from(w).saturating_sub(2 + PAD.len() * 2);
    let mut first = vec![Span::styled(
        prompt.device_name.clone(),
        theme.bold(Tone::Strong),
    )];
    if !prompt.model.is_empty() {
        let lead = if prompt.device_name.is_empty() {
            ""
        } else {
            DETAIL_SEP
        };
        first.push(Span::styled(
            format!("{lead}{}", prompt.model),
            theme.fg(Tone::Muted),
        ));
    }
    let mut body = vec![Line::default(), padded(first), Line::default()];
    for line in para(&theme, &t(BODY), Tone::Muted, inner) {
        body.push(padded(line.spans));
    }
    body.push(Line::default());
    // 指纹整段折行显示：宽度不够就多占几行，绝不截断；放在按钮上面，
    // 停靠位放不下整张卡时先露出来的是它和按钮（卡片内容比框高时露最后几行）。
    body.push(padded(vec![Span::styled(
        t(FINGERPRINT),
        theme.fg(Tone::Muted),
    )]));
    for line in para(&theme, &prompt.fingerprint, Tone::Strong, inner) {
        body.push(padded(line.spans));
    }
    body.push(Line::default());
    let mut buttons = button(&theme, ALLOW_KEY, t(ALLOW), Tone::Accent);
    buttons.push(Span::raw(BUTTON_GAP));
    buttons.extend(button(&theme, REJECT_KEYS, t(REJECT), Tone::Danger));
    body.push(padded(buttons));
    let now = now_ms();
    let seconds = prompt.remaining_secs(now).to_string();
    let mut right = tf(COUNTDOWN, &[("seconds", &seconds)]);
    let waiting = app.mobile.safety_keys_waiting();
    if waiting > 0 {
        let count = waiting.to_string();
        right = format!("{right}{DETAIL_SEP}{}", tf(QUEUED, &[("count", &count)]));
    }
    let hints = safety_key_hints();
    let pairs: Vec<(&str, &str)> = hints
        .iter()
        .map(|(k, d)| (k.as_str(), d.as_str()))
        .collect();
    Card {
        tone: Tone::Warning,
        title: Line::from(Span::styled(
            format!(" {} {} ", theme.glyphs().warn, t(TITLE)),
            theme.badge(Tone::Warning, Tone::OnWarning),
        )),
        right: Line::from(Span::styled(format!(" {right} "), theme.fg(Tone::Warning))),
        bottom: keys_hint(&theme, &pairs),
        body,
        bg: Some(Tone::Surface),
        focus: None,
    }
}
