//! `/mobile` 面板里「手机连接（Beta）」总闸相关的几块：总闸关着时的「未开启」视图、
//! 开着时设备列表后那一行的说明和关闸的二次确认（同移除设备的确认：标题、说明、确认 / 取消）。
//! 只在宿主声明了 `beta_settable` 时出现（见 `crate::mobile::beta`）。

use ratatui::text::{Line, Span};

use super::mobile_panel::note;
use crate::i18n::t;
use crate::theme::{Theme, Tone};

/// 文案键（`tui.json` 的 `mobile` 组）。
const OFF_TITLE: &str = "tui:mobile.beta.offTitle";
const OFF_BODY: &str = "tui:mobile.beta.offBody";
const ENABLE: &str = "tui:mobile.beta.enable";
pub(super) const ROW: &str = "tui:mobile.beta.row";
const ROW_HINT: &str = "tui:mobile.beta.rowHint";
const DISABLE_TITLE: &str = "tui:mobile.beta.disableTitle";
const DISABLE_BODY: &str = "tui:mobile.beta.disableBody";
const DISABLE_CONFIRM: &str = "tui:mobile.beta.disableConfirm";
/// 复用图形版的「关闭」「取消」。
const CLOSE: &str = "kb:channel.mobile.close";
const CANCEL: &str = "kb:channel.mobile.cancel";
/// 按键名。
const KEY_ENABLE: &str = "Enter";
const KEY_CONFIRM: &str = "Enter / Y";
const KEY_ESC: &str = "Esc";
/// 缩进。
const PAD: &str = "    ";

/// 总闸关着时的底边按键说明。
pub(super) fn gate_off_hints() -> Vec<(String, String)> {
    vec![
        (KEY_ENABLE.to_owned(), t(ENABLE)),
        (KEY_ESC.to_owned(), t(CLOSE)),
    ]
}

/// 关闸确认时的底边按键说明。
pub(super) fn confirm_hints() -> Vec<(String, String)> {
    vec![
        (KEY_CONFIRM.to_owned(), t(DISABLE_CONFIRM)),
        (KEY_ESC.to_owned(), t(CANCEL)),
    ]
}

/// 「未开启」视图：标题、说明、Enter 开启。
pub(super) fn gate_off_lines(theme: &Theme, w: usize) -> Vec<Line<'static>> {
    let mut lines = vec![
        Line::default(),
        Line::from(vec![
            Span::raw(PAD),
            Span::styled(t(OFF_TITLE), theme.bold(Tone::Warning)),
        ]),
    ];
    lines.extend(note(theme, &t(OFF_BODY), Tone::Muted, w));
    lines.push(Line::default());
    lines.push(Line::from(vec![
        Span::raw(PAD),
        Span::styled(format!("{KEY_ENABLE} "), theme.bold(Tone::Accent)),
        Span::styled(t(ENABLE), theme.fg(Tone::Accent)),
    ]));
    lines
}

/// 总闸那一行下面的一句说明。
pub(super) fn row_hint(theme: &Theme, w: usize) -> Vec<Line<'static>> {
    note(theme, &t(ROW_HINT), Tone::Subtle, w)
}

/// 关闸前的确认。
pub(super) fn confirm_lines(theme: &Theme, w: usize) -> Vec<Line<'static>> {
    let mut out = vec![Line::from(vec![
        Span::raw(PAD),
        Span::styled(t(DISABLE_TITLE), theme.bold(Tone::Warning)),
    ])];
    out.extend(note(theme, &t(DISABLE_BODY), Tone::Muted, w));
    out.push(Line::from(vec![
        Span::raw(PAD),
        Span::styled(format!("{KEY_CONFIRM} "), theme.bold(Tone::Danger)),
        Span::styled(t(DISABLE_CONFIRM), theme.fg(Tone::Danger)),
        Span::raw("   "),
        Span::styled(format!("{KEY_ESC} "), theme.bold(Tone::Muted)),
        Span::styled(t(CANCEL), theme.fg(Tone::Subtle)),
    ]));
    out
}
