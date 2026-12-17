//! 删除 / 分叉对话的确认卡（`Overlay::ThreadsManage`）：停靠在输入框上方，同 `/mode` 浮层的框。
//! 第一行是宿主给的确认文案，第二行是消息数和更新时间，在跑时再提醒一句（删除会先停掉，分叉只复制到
//! 上一条已结束的回答）。标题和键提示按卡的用途（[`ManageCard::title_key`]、[`ManageCard::keys`]）。

use ratatui::text::{Line, Span};

use crate::app::App;
use crate::i18n::{t, tf};
use crate::text::wrap_plain;
use crate::theme::Tone;
use crate::threads_manage::ManageCard;
use crate::ui::cards::{keys_hint, Card};

/// 正文行首的缩进。
const PAD: &str = " ";

pub fn manage_card(app: &App, card: &ManageCard, w: u16) -> Card {
    let theme = app.theme;
    let inner = usize::from(w).saturating_sub(4);
    let mut body: Vec<Line<'static>> = wrap_plain(&card.prompt, inner)
        .into_iter()
        .map(|row| {
            Line::from(Span::styled(
                format!("{PAD}{row}"),
                theme.bold(Tone::Strong),
            ))
        })
        .collect();
    let count = card.msg_count.to_string();
    let updated = crate::clock::updated(&card.updated_at);
    let meta = if updated.is_empty() {
        tf("tui:threads.delete.meta", &[("count", &count)])
    } else {
        tf(
            "tui:threads.delete.metaUpdated",
            &[("count", &count), ("updated", &updated)],
        )
    };
    body.push(Line::from(Span::styled(
        format!("{PAD}{meta}"),
        theme.fg(Tone::Subtle),
    )));
    if card.busy {
        body.push(Line::from(Span::styled(
            format!("{PAD}{}", t(card.busy_key())),
            theme.fg(Tone::Accent),
        )));
    }
    Card {
        tone: Tone::BorderDim,
        title: Line::from(Span::styled(
            format!(" {} ", t(card.title_key())),
            theme.bold(Tone::Strong),
        )),
        right: Line::default(),
        bottom: keys_hint(&theme, &card.keys()),
        body,
        bg: Some(Tone::Surface),
        focus: None,
    }
}
