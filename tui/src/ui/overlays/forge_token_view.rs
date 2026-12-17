//! 个人令牌浮层的正文（`/forge-token`，对齐稿 t1b §4.3）：令牌创建页地址、掩码输入行、http 再确认。
//! 是 `oauth_view.rs` 的子模块，共用它的 `View` 和按格硬切；地址同样由主循环补写 OSC 8，
//! 终端没有 OSC 8 时就是能复制的纯文本。文案在 `tui:forgeToken.*`。

use ratatui::style::Modifier;
use ratatui::text::{Line, Span};

use super::{chunks, View};
use crate::i18n::{t, tf};
use crate::oauth::{OAuthPanel, Stage, TokenForm};
use crate::theme::{Theme, Tone};

pub(super) const TITLE_KEY: &str = "tui:forgeToken.title";
const OPEN_KEY: &str = "tui:forgeToken.open";
const PASTE_KEY: &str = "tui:forgeToken.paste";
const INSECURE_KEY: &str = "tui:forgeToken.insecureConfirm";
const CONNECTING_KEY: &str = "tui:forgeToken.connecting";
const DEVICE_FLOW_KEY: &str = "tui:forgeToken.deviceFlowHint";
const CONNECT_HINT_KEY: &str = "tui:forgeToken.hint.connect";

/// 这一步的按键说明。
pub(super) fn hints(form: &TokenForm) -> Vec<(String, String)> {
    let pair = |k: &str, d: &str| (k.to_owned(), t(d));
    if form.connecting {
        return Vec::new();
    }
    if form.confirm_insecure {
        return vec![
            pair("Enter", "tui:common.keys.confirm"),
            pair("Esc", "tui:common.keys.cancel"),
        ];
    }
    vec![
        pair("Enter", CONNECT_HINT_KEY),
        pair("Ctrl+U", "tui:oauth.hint.clear"),
        pair("Esc", "tui:common.keys.cancel"),
    ]
}

/// 地址那几行要补写的链接目标（浮层在别的步骤时 `None`）。
pub(super) fn link(panel: &OAuthPanel) -> Option<&str> {
    match &panel.stage {
        Stage::Token(form) if !form.url.is_empty() => Some(&form.url),
        _ => None,
    }
}

pub(super) fn lines(view: &mut View, theme: &Theme, panel: &OAuthPanel, form: &TokenForm) {
    if form.confirm_insecure {
        let host = form.shown_host();
        view.text(theme, &tf(INSECURE_KEY, &[("host", host)]), Tone::Warning);
        return;
    }
    if form.url.is_empty() {
        return view.text(theme, &t(CONNECTING_KEY), Tone::Muted);
    }
    view.text(theme, &t(OPEN_KEY), Tone::Strong);
    view.blank();
    let rows = chunks(&form.url, view.w);
    let style = theme.fg(Tone::Accent).add_modifier(Modifier::UNDERLINED);
    view.url = Some((view.lines.len(), rows.clone()));
    view.lines.extend(
        rows.into_iter()
            .map(|row| Line::from(Span::styled(row, style))),
    );
    if form.device_flow {
        view.blank();
        view.text(theme, &t(DEVICE_FLOW_KEY), Tone::Subtle);
    }
    view.blank();
    view.text(theme, &t(PASTE_KEY), Tone::Muted);
    let mask = theme.glyphs().bullet.repeat(form.input.chars().count());
    view.input(theme, &mask);
    view.error(theme, panel);
    if form.connecting {
        view.text(theme, &t(CONNECTING_KEY), Tone::Subtle);
    }
}
