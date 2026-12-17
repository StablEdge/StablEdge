//! 停靠在输入框上方的卡片（设计稿 §3，`png/04-approval.png`、`png/05-question.png`）：
//! 工具审批卡、Agent 提问卡；「/」浮层也用同一个框。

mod approval;
mod confirm_card;
mod question;
mod secret_card;
use approval::{approval, s};
use question::question;

use ratatui::layout::Rect;
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui::Frame;
use serde_json::Value;

use super::{fill, spans_width};
use crate::app::App;
use crate::commands::desc_text;
use crate::hitl::{Approval, Prompt, Question};
use crate::prompts::option_labels;
use crate::summary::action_label;
use crate::text::{one_line, truncate, width, wrap_plain};
use crate::theme::{Theme, Tone};

/// 差异预览默认露几行（Ctrl+O 看全部）。
const DIFF_PREVIEW: usize = 8;
/// 其他工具的入参表最多几项。
const PARAM_ROWS: usize = 8;
const PARAM_VALUE_MAX: usize = 200;
const PAD: &str = "  ";

pub struct Card {
    pub tone: Tone,
    pub title: Line<'static>,
    pub right: Line<'static>,
    pub bottom: Line<'static>,
    pub body: Vec<Line<'static>>,
    /// 浮层铺底色；卡片不铺。
    pub bg: Option<Tone>,
    /// 内容比框高时，要露出来的那一行（列表光标）；`None` 露最后。
    pub focus: Option<usize>,
}

pub fn render(frame: &mut Frame, theme: &Theme, card: &Card, area: Rect) {
    let mut block = theme
        .bordered(card.tone)
        .title(card.title.clone())
        .title(card.right.clone().right_aligned())
        .title_bottom(card.bottom.clone());
    if let Some(bg) = card.bg {
        block = block.style(theme.bg(bg));
    }
    let inner = block.inner(area);
    frame.render_widget(ratatui::widgets::Clear, area);
    frame.render_widget(block, area);
    let skip = body_skip(card, usize::from(inner.height));
    let lines: Vec<Line<'static>> = card.body[skip..].to_vec();
    frame.render_widget(Paragraph::new(lines), inner);
}

/// 框里能放 `h` 行时，内容从第几行开始露：有光标行就让它露出来，否则露最后的部分
/// （按钮在下面，比开头更要紧）。
pub fn body_skip(card: &Card, h: usize) -> usize {
    match card.focus {
        Some(row) => (row + 2)
            .saturating_sub(h)
            .min(card.body.len().saturating_sub(h)),
        None => card.body.len().saturating_sub(h),
    }
}

/// 卡片底边那行按键说明。按键和说明都可以直接写语言键（`tui:` 开头），这里按当前语言取。
pub fn keys_hint(theme: &Theme, pairs: &[(&str, &str)]) -> Line<'static> {
    let mut spans = vec![Span::raw(" ")];
    for (k, d) in pairs {
        let (k, d) = (desc_text(k), desc_text(d));
        spans.push(Span::styled(k, theme.fg(Tone::Muted)));
        if !d.is_empty() {
            spans.push(Span::styled(format!(" {d}"), theme.fg(Tone::Subtle)));
        }
        spans.push(Span::raw("  "));
    }
    Line::from(spans)
}

fn padded(spans: Vec<Span<'static>>) -> Line<'static> {
    let mut all = vec![Span::raw(PAD)];
    all.extend(spans);
    Line::from(all)
}

/// 停靠的方案卡（计划模式，`App::focused_plan`）：标题 + 状态，正文同对话流里的方案块，
/// 选中的问题露在框里；还有没答的题时底边提示答完才能执行。
pub fn plan_card(app: &App, w: u16) -> Option<Card> {
    let card = app.transcript.plan_at(app.focused_plan()?)?;
    let theme = &app.theme;
    let g = theme.glyphs();
    let inner = usize::from(w).saturating_sub(3);
    let selected = card
        .questions
        .len()
        .checked_sub(1)
        .map(|last| app.plan.cursor.min(last));
    let mut body = Vec::new();
    let focus = super::blocks::plan_body(theme, card, inner, selected, &mut body);
    let blocked = card.executable() && card.unanswered().is_some();
    let bottom = if blocked {
        Line::from(Span::styled(
            format!(" {} ", crate::i18n::t("chat:plan.answerAllToExecuteHint")),
            theme.fg(Tone::Warning),
        ))
    } else {
        Line::default()
    };
    Some(Card {
        tone: Tone::Accent,
        title: Line::from(Span::styled(
            format!(" {} {} ", g.todo, one_line(&card.title, inner / 2)),
            theme.bold(Tone::Strong),
        )),
        right: Line::from(Span::styled(
            format!(" {} ", crate::i18n::t(card.status_key())),
            theme.fg(super::blocks::status_tone(card)),
        )),
        bottom,
        body,
        bg: None,
        focus,
    })
}

/// 队首的卡片（没有就 `None`）。`w` 是卡片外宽。
pub fn card(app: &App, w: u16) -> Option<Card> {
    let inner = usize::from(w).saturating_sub(2 + PAD.len() * 2);
    let pending = app.prompts.len().saturating_sub(1);
    match app.prompts.front()? {
        Prompt::Approval(a) => Some(approval(app, a, inner, pending)),
        Prompt::Question(q) => Some(question(&app.theme, q, inner)),
        Prompt::Secret(c) => Some(secret_card::secret_card(&app.theme, c, inner)),
        Prompt::Confirm(c) => Some(confirm_card::confirm_card(&app.theme, c, inner)),
    }
}
