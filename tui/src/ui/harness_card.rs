//! 中断后的「继续 / 放弃」卡（同图形版 `HarnessInterruptedCard`）：停靠在输入框上方，审批 / 提问卡和
//! 浮层优先。按键在 `app::harness`（Enter 继续、Ctrl+X 放弃、Esc 收起，只在输入框空着时）。

use ratatui::text::{Line, Span};

use super::cards::{keys_hint, Card};
use crate::app::App;
use crate::i18n::{t, tf};
use crate::text::{truncate, width, wrap_plain};
use crate::theme::Tone;

/// 图形版的标题、说明、按钮文案。
const KEY_TITLE: &str = "chat:harness.resume.title";
const KEY_PAUSED_TITLE: &str = "chat:harness.resume.pausedTitle";
const KEY_DESCRIPTION: &str = "chat:harness.resume.description";
const KEY_CONTINUE: &str = "chat:harness.resume.continue";
const KEY_ABANDON: &str = "chat:harness.resume.abandon";
/// 终端自己的：收起、计数。
const KEY_HIDE: &str = "tui:harness.hide";
const KEY_COUNT: &str = "tui:harness.count";
/// 卡片底边的键名。
const RESUME_KEY: &str = "Enter";
const ABANDON_KEY: &str = "Ctrl+X";
const HIDE_KEY: &str = "Esc";
const PAD: &str = "  ";
/// 标题和计数之间留几格。
const COUNT_GAP: usize = 2;

fn padded(spans: Vec<Span<'static>>) -> Line<'static> {
    let mut all = vec![Span::raw(PAD)];
    all.extend(spans);
    Line::from(all)
}

/// 有卡就出（没有为 `None`）。`w` 是卡片外宽。
pub fn card(app: &App, w: u16) -> Option<Card> {
    let card = app.harness.card.as_ref()?;
    let theme = app.theme;
    let inner = usize::from(w).saturating_sub(2 + PAD.len() * 2);
    let done = card.done.to_string();
    let total = card.total.to_string();
    let count = tf(KEY_COUNT, &[("done", &done), ("total", &total)]);
    let room = inner.saturating_sub(width(&count) + COUNT_GAP);
    let mut body = vec![padded(vec![
        Span::styled(truncate(card.title.trim(), room), theme.bold(Tone::Strong)),
        Span::raw(" ".repeat(COUNT_GAP)),
        Span::styled(count, theme.fg(Tone::Subtle)),
    ])];
    if !card.step.is_empty() {
        let description = tf(KEY_DESCRIPTION, &[("todo", &card.step)]);
        for row in wrap_plain(&description, inner) {
            body.push(padded(vec![Span::styled(row, theme.fg(Tone::Muted))]));
        }
    }
    let title_key = if card.interrupted {
        KEY_TITLE
    } else {
        KEY_PAUSED_TITLE
    };
    let (resume, abandon, hide) = (t(KEY_CONTINUE), t(KEY_ABANDON), t(KEY_HIDE));
    Some(Card {
        tone: Tone::Warning,
        title: Line::from(Span::styled(
            format!(" {} ", t(title_key)),
            theme.badge(Tone::Warning, Tone::OnWarning),
        )),
        right: Line::default(),
        bottom: keys_hint(
            &theme,
            &[
                (RESUME_KEY, &resume),
                (ABANDON_KEY, &abandon),
                (HIDE_KEY, &hide),
            ],
        ),
        body,
        bg: None,
        focus: None,
    })
}
