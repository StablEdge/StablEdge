//! 密钥类提问卡（`secret_cards`）：凭据卡用户名明文、密码掩码；密钥卡每个变量一个掩码框、已有的
//! 标「将覆盖」、组名可改；删除 / 授权 / 插件接入卡只有两个按钮，列出变量名和主机。
//! 掩码框每个字符一个圆点，Ctrl+R 切换显示明文（同图形版）。

use super::*;
use crate::secret_cards::{names, Kind, SecretCard, NAME_SEPARATOR};

fn title_text(card: &SecretCard) -> String {
    let spec = &card.spec;
    match card.kind {
        Kind::Credential => t!("tui:secret.credential.title", domain = s(spec, "domain")),
        Kind::SecretEnv => t!("tui:secret.env.title"),
        Kind::Delete => t!("tui:secret.delete.title"),
        Kind::TokenGrant => t!("tui:secret.grant.token"),
        Kind::RemoteGrant => t!("tui:secret.grant.remote", host = s(spec, "host")),
        Kind::PluginActivation => {
            t!("tui:secret.plugin.title", name = s(spec, "plugin_name"))
        }
    }
}

/// 一行「名字：值」；值按掩码显示。
fn input_line(theme: &Theme, card: &SecretCard, at: usize, inner: usize) -> Line<'static> {
    let g = theme.glyphs();
    let input = &card.inputs[at];
    let here = card.focus == at;
    let shown = if input.masked && !card.reveal {
        g.bullet.repeat(input.value.chars().count())
    } else {
        input.value.to_string()
    };
    let mut spans = vec![
        Span::styled(
            if here { g.bar } else { " " }.to_owned(),
            theme.fg(Tone::Accent),
        ),
        Span::styled(format!(" {}  ", input.label()), theme.fg(Tone::Muted)),
        Span::styled(tail_fit_value(&shown, inner / 2), theme.bold(Tone::Strong)),
    ];
    if here {
        spans.push(Span::styled("_", theme.fg(Tone::Accent)));
    }
    if input.overwrite {
        let tag = format!("  {}", t!("tui:secret.env.overwrite"));
        spans.push(Span::styled(tag, theme.fg(Tone::Warning)));
    }
    let line = Line::from(spans);
    if here {
        fill(line, inner + PAD.len(), theme.selected())
    } else {
        line
    }
}

/// 输入太长时露末尾（光标在末尾）。
fn tail_fit_value(text: &str, max: usize) -> String {
    crate::text::tail_fit(text, max.max(1))
}

/// 按钮行：［主动作］［拒绝］。
pub(super) fn buttons(
    theme: &Theme,
    labels: [String; 2],
    focused: bool,
    choice: usize,
) -> Line<'static> {
    let mut spans = vec![Span::raw(PAD)];
    for (i, label) in labels.into_iter().enumerate() {
        let style = if focused && choice == i {
            theme.badge(Tone::Accent, Tone::OnAccent)
        } else {
            theme.fg(Tone::Strong)
        };
        spans.push(Span::styled(format!(" {label} "), style));
        spans.push(Span::raw("  "));
    }
    Line::from(spans)
}

pub(super) fn secret_card(theme: &Theme, card: &SecretCard, inner: usize) -> Card {
    let g = theme.glyphs();
    let spec = &card.spec;
    let mut body = vec![Line::default()];
    for row in wrap_plain(s(spec, "question"), inner) {
        body.push(padded(vec![Span::styled(row, theme.fg(Tone::Strong))]));
    }
    let listed = names(spec, "names");
    if !listed.is_empty() && card.kind != Kind::SecretEnv {
        body.push(padded(vec![Span::styled(
            one_line(&listed.join(NAME_SEPARATOR), inner),
            theme.fg(Tone::Muted),
        )]));
    }
    body.push(Line::default());
    for at in 0..card.inputs.len() {
        body.push(input_line(theme, card, at, inner));
    }
    if let Some(error) = &card.error {
        body.push(padded(vec![Span::styled(
            format!("{} {}", g.fail, one_line(error, inner)),
            theme.fg(Tone::Danger),
        )]));
    }
    body.push(Line::default());
    let labels = [t(card.kind.button_key()), t("tui:secret.decline")];
    body.push(buttons(theme, labels, card.on_buttons(), card.choice));
    body.push(Line::default());
    let mut keys = vec![
        (g.arrows_ud, "tui:common.keys.select"),
        ("Enter", "tui:common.keys.confirm"),
    ];
    if card.inputs.iter().any(|i| i.masked) {
        keys.push(("Ctrl+R", "tui:secret.toggleReveal"));
    }
    keys.push(("Esc", "tui:chat.question.skip"));
    Card {
        tone: Tone::Warning,
        title: Line::from(Span::styled(
            format!(" {} {} ", g.ask, title_text(card)),
            theme.badge(Tone::Warning, Tone::OnWarning),
        )),
        right: Line::from(Span::styled(
            format!(" {} ", t("tui:secret.localOnly")),
            theme.fg(Tone::Subtle),
        )),
        bottom: keys_hint(theme, &keys),
        body,
        bg: None,
        focus: None,
    }
}

fn t(key: &str) -> String {
    crate::i18n::t(key)
}
