//! 掩码输入凭据的卡（`Overlay::Secret`）：停靠在输入框上方，同删除确认卡的框。
//! 第一行是说明，第二行只画圆点（还没输时是灰字提示），SSH 再补一句「空着回车不设 / 不改」。
//! 原文从不进画面。

use ratatui::text::{Line, Span};

use crate::app::App;
use crate::i18n::t;
use crate::projects::SecretPrompt;
use crate::text::wrap_plain;
use crate::theme::Tone;
use crate::ui::cards::{keys_hint, Card};

/// 正文行首的缩进。
const PAD: &str = " ";

pub fn secret_card(app: &App, prompt: &SecretPrompt, w: u16) -> Card {
    let theme = app.theme;
    let inner = usize::from(w).saturating_sub(4);
    let mut body: Vec<Line<'static>> = wrap_plain(&prompt.prompt_text(), inner)
        .into_iter()
        .map(|row| {
            Line::from(Span::styled(
                format!("{PAD}{row}"),
                theme.bold(Tone::Strong),
            ))
        })
        .collect();
    let field = if prompt.is_empty() {
        Span::styled(
            format!("{PAD}{}", t("tui:projects.secret.empty")),
            theme.fg(Tone::Subtle),
        )
    } else {
        Span::styled(format!("{PAD}{}", prompt.masked()), theme.fg(Tone::Accent))
    };
    body.push(Line::from(field));
    if prompt.allow_empty() {
        body.push(Line::from(Span::styled(
            format!("{PAD}{}", t("tui:projects.secret.emptyKeeps")),
            theme.fg(Tone::Subtle),
        )));
    }
    Card {
        tone: Tone::BorderDim,
        title: Line::from(Span::styled(
            format!(" {} ", t(prompt.title_key())),
            theme.bold(Tone::Strong),
        )),
        right: Line::default(),
        bottom: keys_hint(&theme, &prompt.keys()),
        body,
        bg: Some(Tone::Surface),
        focus: None,
    }
}
