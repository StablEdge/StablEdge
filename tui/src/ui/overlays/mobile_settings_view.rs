//! `/mobile` 面板里手机三项设置的两块（见 `crate::mobile::settings`）：
//! 顶上一行中转（开着没有 · 连接状态，R 切换）、每台手机下面一行安全档（S 切换），
//! 以及从开到关的二次确认（同关总闸：标题、说明、确认 / 取消）。宿主没列能力时整块不画。

use ratatui::text::{Line, Span};

use super::mobile_panel::note;
use crate::i18n::{t, tf};
use crate::mobile::{
    Device, MobilePanel, MobileState, Relay, SettingOff, RELAY_BACKOFF, RELAY_CONNECTING,
    RELAY_DISABLED, RELAY_ONLINE,
};
use crate::theme::{Theme, Tone};

/// 文案键（`tui.json` 的 `mobile` 组）。
const RELAY_LABEL: &str = "tui:mobile.relay.label";
const RELAY_HINT: &str = "tui:mobile.relay.hint";
const RELAY_OFF_TITLE: &str = "tui:mobile.relay.disableTitle";
const RELAY_OFF_BODY: &str = "tui:mobile.relay.disableBody";
const RELAY_OFF_CONFIRM: &str = "tui:mobile.relay.disableConfirm";
const RELAY_KEY_HINT: &str = "tui:mobile.relay.keyHint";
const SAFETY_ON: &str = "tui:mobile.safety.on";
const SAFETY_ON_NO_KEY: &str = "tui:mobile.safety.onNoKey";
const SAFETY_OFF: &str = "tui:mobile.safety.off";
const SAFETY_OFF_TITLE: &str = "tui:mobile.safety.disableTitle";
const SAFETY_OFF_BODY: &str = "tui:mobile.safety.disableBody";
const SAFETY_OFF_CONFIRM: &str = "tui:mobile.safety.disableConfirm";
const SAFETY_KEY_HINT: &str = "tui:mobile.safety.keyHint";
/// 复用图形版的「取消」。
const CANCEL: &str = "kb:channel.mobile.cancel";
/// 按键名。
const KEY_RELAY: &str = "R";
const KEY_SAFETY: &str = "S";
const KEY_CONFIRM: &str = "Enter / Y";
const KEY_ESC: &str = "Esc";
/// 缩进。
const PAD: &str = "  ";
const DEEP: &str = "    ";

fn state_tone(relay: &Relay) -> Tone {
    match relay.state.as_str() {
        RELAY_ONLINE => Tone::Success,
        RELAY_DISABLED => Tone::Subtle,
        RELAY_CONNECTING | RELAY_BACKOFF => Tone::Warning,
        _ => Tone::Danger,
    }
}

/// 在确认里时的底边按键说明；不在确认里为 `None`。
pub(super) fn confirm_hints(panel: &MobilePanel) -> Option<Vec<(String, String)>> {
    let label = match panel.confirm_off.as_ref()? {
        SettingOff::Relay => RELAY_OFF_CONFIRM,
        SettingOff::Safety(_) => SAFETY_OFF_CONFIRM,
    };
    Some(vec![
        (KEY_CONFIRM.to_owned(), t(label)),
        (KEY_ESC.to_owned(), t(CANCEL)),
    ])
}

/// 列表视图里多出来的按键说明：有中转时 R，光标在设备行上且能调安全档时 S。
pub(super) fn key_hints(panel: &MobilePanel, state: &MobileState) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if state.relay_shown().is_some() {
        out.push((KEY_RELAY.to_owned(), t(RELAY_KEY_HINT)));
    }
    if state.caps.device_safety && panel.device(state).is_some() {
        out.push((KEY_SAFETY.to_owned(), t(SAFETY_KEY_HINT)));
    }
    out
}

fn confirm_block(
    theme: &Theme,
    title: String,
    body: &str,
    confirm: &str,
    w: usize,
) -> Vec<Line<'static>> {
    let mut out = vec![Line::from(vec![
        Span::raw(DEEP),
        Span::styled(title, theme.bold(Tone::Warning)),
    ])];
    out.extend(note(theme, &t(body), Tone::Muted, w));
    out.push(Line::from(vec![
        Span::raw(DEEP),
        Span::styled(format!("{KEY_CONFIRM} "), theme.bold(Tone::Danger)),
        Span::styled(t(confirm), theme.fg(Tone::Danger)),
        Span::raw("   "),
        Span::styled(format!("{KEY_ESC} "), theme.bold(Tone::Muted)),
        Span::styled(t(CANCEL), theme.fg(Tone::Subtle)),
    ]));
    out
}

/// 面板顶上的中转一行（加上关之前的确认）；没有中转这一项时为空。
pub(super) fn relay_lines(
    theme: &Theme,
    state: &MobileState,
    panel: &MobilePanel,
    w: usize,
) -> Vec<Line<'static>> {
    let Some(relay) = state.relay_shown() else {
        return Vec::new();
    };
    let g = theme.glyphs();
    let mark = if relay.enabled {
        g.check_on
    } else {
        g.check_off
    };
    let mut lines = vec![Line::from(vec![
        Span::raw(PAD),
        Span::styled(mark, theme.fg(Tone::Accent)),
        Span::raw(" "),
        Span::styled(t(RELAY_LABEL), theme.bold(Tone::Strong)),
        Span::raw("  "),
        Span::styled(relay.summary(), theme.fg(state_tone(relay))),
    ])];
    lines.extend(note(theme, &t(RELAY_HINT), Tone::Subtle, w));
    if panel.confirm_off == Some(SettingOff::Relay) {
        lines.extend(confirm_block(
            theme,
            t(RELAY_OFF_TITLE),
            RELAY_OFF_BODY,
            RELAY_OFF_CONFIRM,
            w,
        ));
    }
    lines
}

/// 一台手机下面的安全档一行（加上关之前的确认）；宿主没列能力时为空。
pub(super) fn device_lines(
    theme: &Theme,
    state: &MobileState,
    panel: &MobilePanel,
    device: &Device,
    w: usize,
) -> Vec<Line<'static>> {
    if !state.caps.device_safety {
        return Vec::new();
    }
    let (key, tone) = match (device.safety_allowed, device.safety_key_registered) {
        (true, true) => (SAFETY_ON, Tone::Success),
        (true, false) => (SAFETY_ON_NO_KEY, Tone::Warning),
        (false, _) => (SAFETY_OFF, Tone::Subtle),
    };
    let mut lines = note(theme, &t(key), tone, w);
    if panel.confirm_off.as_ref() == Some(&SettingOff::Safety(device.id.clone())) {
        lines.extend(confirm_block(
            theme,
            tf(SAFETY_OFF_TITLE, &[("name", &device.name)]),
            SAFETY_OFF_BODY,
            SAFETY_OFF_CONFIRM,
            w,
        ));
    }
    lines
}
