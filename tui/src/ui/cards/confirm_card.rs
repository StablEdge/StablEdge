//! 派发卡、任务操作卡（`confirm_cards`）：上面是宿主规整后的题面，下面是本人能改的栏位和
//! ［确认］［取消］。派发卡每个同事一行（值是账号，没对上账号的标警告色，Ctrl+D 去掉）；
//! 执行中按钮变灰、提示「执行中」。转发卡（支7a）的各行由 `confirm_cards::share_view` 给出，这里只管画。
//! 登记点（me-strip [registry]）：转发卡只有团队版有，画它的部分跟 `feature = "me"` 关掉。

use super::*;
#[cfg(not(feature = "me"))]
use crate::confirm_cards::share_view::{self, ShareLine};
use crate::confirm_cards::{ConfirmCard, Field};

/// 任务操作卡标题的语言键前缀，后接 `action`（accept / decline / approve / return / decide_external）。
const ACTION_TITLE_PREFIX: &str = "tui:confirm.action.";
/// 派发卡栏位名的语言键前缀，后接栏位键。
const FIELD_LABEL_PREFIX: &str = "tui:confirm.field.";

fn title_text(card: &ConfirmCard) -> String {
    if card.is_share() {
        return t("tui:confirm.share.title");
    }
    if card.is_dispatch() {
        return t("tui:confirm.dispatch.title");
    }
    let action = s(&card.card, "action");
    t!(
        &format!("{ACTION_TITLE_PREFIX}{action}"),
        platform = s(&card.card, "platform")
    )
}

fn label(field: &Field) -> String {
    if field.colleague {
        field.key.clone()
    } else {
        t(&format!("{FIELD_LABEL_PREFIX}{}", field.key))
    }
}

/// 一栏「名字：值」；同事没账号时值处写「未对上账号」。
fn field_line(theme: &Theme, card: &ConfirmCard, at: usize, inner: usize) -> Line<'static> {
    let g = theme.glyphs();
    let field = &card.fields[at];
    let here = card.focus == at && !card.busy;
    let missing = field.colleague && field.value.trim().is_empty();
    let (value, tone) = if missing && !here {
        (t("tui:confirm.field.noAccount"), Tone::Warning)
    } else {
        (
            crate::text::tail_fit(&field.value, (inner / 2).max(1)),
            Tone::Strong,
        )
    };
    let mut spans = vec![
        Span::styled(
            if here { g.bar } else { " " }.to_owned(),
            theme.fg(Tone::Accent),
        ),
        Span::styled(
            format!(" {}  ", one_line(&label(field), inner / 3)),
            theme.fg(if missing { Tone::Warning } else { Tone::Muted }),
        ),
        Span::styled(value, theme.bold(tone)),
    ];
    if here {
        spans.push(Span::styled("_", theme.fg(Tone::Accent)));
    }
    let line = Line::from(spans);
    if here {
        fill(line, inner + PAD.len(), theme.selected())
    } else {
        line
    }
}

/// 转发卡的一行：光标行高亮，文字栏带输入光标。
#[cfg(not(feature = "me"))]
fn share_line(theme: &Theme, card: &ConfirmCard, line: &ShareLine, inner: usize) -> Line<'static> {
    let here = line.at == Some(card.focus) && !card.busy;
    let text = if here && line.input {
        crate::text::tail_fit(&line.text, inner.saturating_sub(2))
    } else {
        one_line(&line.text, inner.saturating_sub(2))
    };
    let mark = if here { theme.glyphs().bar } else { " " };
    let mut spans = vec![
        Span::styled(mark.to_owned(), theme.fg(Tone::Accent)),
        Span::styled(format!(" {text}"), theme.fg(line.tone)),
    ];
    if here && line.input {
        spans.push(Span::styled("_", theme.fg(Tone::Accent)));
    }
    if here {
        fill(Line::from(spans), inner + PAD.len(), theme.selected())
    } else {
        Line::from(spans)
    }
}

/// 任务操作卡的题面：任务标题、来自谁、截止时间，执行预告和外部审批链接。
fn preview_lines(theme: &Theme, card: &ConfirmCard, inner: usize, body: &mut Vec<Line<'static>>) {
    let preview = &card.card["preview"];
    let title = s(preview, "title");
    if !title.is_empty() {
        for row in wrap_plain(title, inner) {
            body.push(padded(vec![Span::styled(row, theme.bold(Tone::Strong))]));
        }
    }
    let rows = [
        ("tui:confirm.preview.from", s(preview, "from")),
        ("tui:confirm.preview.dueAt", s(preview, "due_at")),
        ("tui:confirm.preview.url", s(&card.card, "url")),
        (
            "tui:confirm.preview.exec",
            s(&card.card["exec_preview"], "reason"),
        ),
    ];
    for (key, value) in rows.into_iter().filter(|(_, v)| !v.is_empty()) {
        let text = format!("{}  {value}", t(key));
        body.push(padded(vec![Span::styled(
            one_line(&text, inner),
            theme.fg(Tone::Muted),
        )]));
    }
}

pub(super) fn confirm_card(theme: &Theme, card: &ConfirmCard, inner: usize) -> Card {
    let g = theme.glyphs();
    let mut body = vec![Line::default()];
    if !card.is_dispatch() && !card.is_share() {
        preview_lines(theme, card, inner, &mut body);
        body.push(Line::default());
    }
    let mut focus = None;
    #[cfg(not(feature = "me"))]
    for line in card
        .share
        .iter()
        .flat_map(|share| share_view::lines(share, g, inner))
    {
        if line.at.is_some_and(|at| at == card.focus) {
            focus = Some(body.len());
        }
        body.push(share_line(theme, card, &line, inner));
    }
    for at in 0..card.fields.len() {
        if card.focus == at {
            focus = Some(body.len());
        }
        body.push(field_line(theme, card, at, inner));
    }
    if let Some(error) = &card.error {
        body.push(padded(vec![Span::styled(
            format!("{} {}", g.fail, one_line(error, inner)),
            theme.fg(Tone::Danger),
        )]));
    }
    body.push(Line::default());
    if card.busy {
        body.push(padded(vec![Span::styled(
            t("tui:confirm.inFlight"),
            theme.fg(Tone::Subtle),
        )]));
    } else {
        let send = if card.is_share() {
            "tui:confirm.share.send"
        } else {
            "tui:confirm.confirm"
        };
        let labels = [t(send), t("tui:confirm.cancel")];
        if card.on_buttons() {
            focus = Some(body.len());
        }
        body.push(super::secret_card::buttons(
            theme,
            labels,
            card.on_buttons(),
            card.choice,
        ));
    }
    body.push(Line::default());
    Card {
        tone: Tone::Warning,
        title: Line::from(Span::styled(
            format!(" {} {} ", g.ask, one_line(&title_text(card), inner / 2)),
            theme.badge(Tone::Warning, Tone::OnWarning),
        )),
        right: Line::default(),
        bottom: keys_hint(theme, &hint_keys(card, g.arrows_ud, g.arrows_lr)),
        body,
        bg: None,
        focus,
    }
}

fn hint_keys<'a>(
    card: &ConfirmCard,
    arrows: &'a str,
    arrows_lr: &'a str,
) -> Vec<(&'a str, &'static str)> {
    if card.busy {
        return vec![
            ("Enter", "tui:confirm.refresh"),
            ("Esc", "tui:chat.question.skip"),
        ];
    }
    let mut keys = vec![
        (arrows, "tui:common.keys.select"),
        ("Enter", "tui:common.keys.confirm"),
    ];
    if card.is_share() {
        keys.push(("Space", "tui:confirm.share.toggle"));
        keys.push((arrows_lr, "tui:confirm.share.choose"));
        keys.push(("Ctrl+D", "tui:confirm.share.remove"));
    }
    if card.fields.iter().any(|f| f.colleague) {
        keys.push(("Ctrl+D", "tui:confirm.removeColleague"));
    }
    keys.push(("Esc", "tui:chat.question.skip"));
    keys
}

fn t(key: &str) -> String {
    crate::i18n::t(key)
}
