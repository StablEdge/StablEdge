//! 对话屏（设计稿 §1）：状态栏、对话流（底部对齐）、停靠卡片 / 浮层、运行状态行、输入框、提示行。

use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui::Frame;

use super::cards::{self, Card};
use super::{
    blocks, composer, focus, harness_bar, harness_card, help, overlays, rule, sidebar, status,
    todo_bar,
};
use crate::app::{App, Overlay};
use crate::text::width;
use crate::theme::Tone;

/// 超宽终端正文最多这么宽（§1、§9）。
const WIDE: u16 = 140;
/// 右侧对话栏从正文右边开始画（`ui/sidebar.rs`）。
pub(super) const WIDE_BODY: u16 = 120;
/// 停靠卡片至少给对话流留几行。
const MIN_FLOW: u16 = 3;

pub fn draw(frame: &mut Frame, app: &mut App) {
    let area = frame.area();
    let theme = app.theme;
    let model_open = matches!(app.overlay, Some(Overlay::Model(_)));
    status::chat_bar(frame, app, Rect::new(0, 0, area.width, 1), model_open);
    let hint_h = u16::from(super::hint_visible(area));
    let inner_w = area.width.saturating_sub(4);
    let input = composer::input_rows(app, inner_w);
    let input_h = input.rows.len() as u16 + 2;
    let bar_h = focus::bar_height(app);
    let bottom = hint_h + input_h + 1 + bar_h;
    // Linux 纯文字控制台退成英文时，状态栏下面一到几行英文说明（平时为空、不占行）。
    let notice = super::vt_notice::lines(&theme, area.width);
    let notice_h = u16::try_from(notice.len()).unwrap_or(0);
    if notice_h > 0 {
        frame.render_widget(
            Paragraph::new(notice),
            Rect::new(0, 1, area.width, notice_h),
        );
    }
    let top = 1 + notice_h;
    let body = Rect::new(0, top, area.width, area.height.saturating_sub(top + bottom));
    // 专注条在运行状态行上面（输入框上方）。
    focus::bar(frame, app, Rect::new(0, body.bottom(), area.width, bar_h));
    let running = Rect::new(0, body.bottom() + bar_h, area.width, 1);
    let input_area = Rect::new(1, running.bottom(), area.width.saturating_sub(2), input_h);
    composer::running_line(frame, app, running);
    composer::input_box(frame, app, input_area, input);
    if hint_h > 0 {
        composer::hint_line(
            frame,
            app,
            Rect::new(0, area.height.saturating_sub(1), area.width, 1),
        );
    }
    let text_w = if area.width >= WIDE {
        WIDE_BODY
    } else {
        area.width.saturating_sub(2)
    };
    let mut cursor = None;
    // 手机配对确认卡最优先占停靠位（60 秒内要回），其次安全公钥确认卡（排队的一次一张）。
    let view: &App = app;
    let pair_card = view
        .mobile
        .prompt
        .as_ref()
        .map(|prompt| overlays::pair_prompt_card(view, prompt, text_w))
        .or_else(|| {
            let prompt = view.mobile.safety_key()?;
            Some(overlays::safety_key_card(view, prompt, text_w))
        });
    let pair_shown = pair_card.is_some();
    let docked: Option<Card> = match &app.overlay {
        _ if pair_shown => pair_card,
        Some(Overlay::Slash(menu)) => Some(overlays::slash_card(app, menu, text_w)),
        Some(Overlay::Mode(picker)) => Some(overlays::mode_card(app, picker, text_w)),
        Some(Overlay::ThreadsManage(card)) => Some(overlays::manage_card(app, card, text_w)),
        Some(Overlay::Secret(prompt)) => Some(overlays::secret_card(app, prompt, text_w)),
        #[cfg(not(feature = "me"))]
        Some(Overlay::Team(card)) => Some(overlays::team_card(app, card, text_w)),
        #[cfg(not(feature = "me"))]
        Some(Overlay::AuditNotice(card)) => Some(overlays::audit_notice_card(app, card, text_w)),
        #[cfg(not(feature = "me"))]
        None if app.mention_open() => overlays::mention_card(app, text_w),
        Some(Overlay::Focus(panel)) => {
            let (card, at) = focus::panel_card(app, panel, text_w);
            cursor = at;
            Some(card)
        }
        // 审批 / 提问卡优先，其次方案卡（自己管收起），最后 Complex 的「继续 / 放弃」卡。
        _ => cards::card(app, text_w)
            .filter(|_| !app.card_folded)
            .or_else(|| cards::plan_card(app, text_w))
            .or_else(|| harness_card::card(app, text_w).filter(|_| !app.card_folded)),
    };
    // Complex 进度条贴着输入区，停靠卡片 / 待办条挤在它上面；浮层仍占整个对话区。
    let dock = harness_bar::place(frame, app, body, text_w, MIN_FLOW);
    let mut flow = dock;
    let room = dock.height.saturating_sub(MIN_FLOW);
    if let Some(card) = docked {
        let h = (card.body.len() as u16).saturating_add(2).min(room);
        let rect = Rect::new(1, dock.bottom().saturating_sub(h), text_w, h);
        flow.height = flow.height.saturating_sub(h);
        cards::render(frame, &theme, &card, rect);
        if let Some(at) = cursor {
            focus::place_cursor(frame, &card, at, rect);
        }
    } else if let Some(items) = app.transcript.docked_items(app.turn.is_some()) {
        // 卡片 / 浮层占着停靠位时让它们；待办条只在空着时停靠。
        let rows = todo_bar::lines(app, items, usize::from(text_w));
        let h = (rows.len() as u16).min(room);
        let rect = Rect::new(1, dock.bottom().saturating_sub(h), text_w, h);
        flow.height = flow.height.saturating_sub(h);
        todo_bar::draw(frame, app, rows, rect);
    }
    messages(frame, app, Rect::new(1, flow.y, text_w, flow.height));
    // 右侧对话栏画在正文右边的空白里，先于下面的浮层（浮层盖在它上面）。
    if let Some(rect) = sidebar::sidebar_rect(area.width, body, app.sidebar.on) {
        sidebar::draw(frame, app, rect);
    }
    // 确认卡开着时整屏浮层让出卡片那几行，不盖住它。
    let over = if pair_shown { flow } else { body };
    let mut links = Vec::new();
    match &app.overlay {
        Some(Overlay::Model(picker)) => overlays::model(frame, app, picker, over),
        Some(Overlay::Help) => help::draw(frame, app, over),
        Some(Overlay::Mobile(panel)) => links = overlays::mobile_panel(frame, app, panel, over),
        Some(Overlay::OAuth(panel)) => links = overlays::oauth_panel(frame, &theme, panel, over),
        Some(Overlay::Manage(panel)) => overlays::manage_panel(frame, app, panel, over),
        Some(Overlay::Connect(panel)) => overlays::connect_panel(frame, app, panel, over),
        Some(Overlay::SyncPanels(panel)) => overlays::sync_panels(frame, &theme, panel, over),
        Some(Overlay::Git(panel)) => overlays::git_panel(frame, &theme, panel, over),
        Some(Overlay::AccountData(panel)) => overlays::account_data(frame, &theme, panel, over),
        Some(Overlay::Memory(panel)) => {
            overlays::draw_view(frame, &theme, &panel.view(theme.glyphs()), over);
        }
        #[cfg(feature = "me")]
        Some(Overlay::MeModels(panel)) => {
            overlays::draw_view(frame, &theme, &panel.view(theme.glyphs()), over);
        }
        _ => {}
    }
    // 画完由主循环补写 OSC 8（`App::write_links`）。
    match &mut app.overlay {
        Some(Overlay::OAuth(panel)) => panel.links = links,
        Some(Overlay::Mobile(panel)) => panel.links = links,
        _ => {}
    }
}

/// 对话流：从最新往上排，按 `scroll` 往上翻。
fn messages(frame: &mut Frame, app: &mut App, area: Rect) {
    if area.height == 0 {
        return;
    }
    let theme = app.theme;
    let w = usize::from(area.width.saturating_sub(1));
    let mut lines: Vec<Line<'static>> = Vec::new();
    // 每块第一行在第几行（算「更早的 N 条已收起」）。
    let mut starts = Vec::with_capacity(app.transcript.blocks.len());
    // 欢迎横幅是对话流的第一块，随对话往上滚走；不算进「更早的 N 条已收起」。
    lines.extend(super::welcome::lines(app, w));
    let mut prev = None;
    // 停靠中的待办块不在对话流里重复画（轮末回到对话流）。
    let docked = app.transcript.docked_todo(app.turn.is_some());
    // 停靠着的方案卡同理。
    let plan = app.focused_plan();
    // 办公室：负责人的每段回复上面标「负责人 · 名字」（成员是子代理行，自带名字）。
    let lead = app.lead_label();
    for (i, block) in app.transcript.blocks.iter().enumerate() {
        starts.push(lines.len());
        if Some(i) == docked || Some(i) == plan {
            continue;
        }
        let mut rendered = blocks::render(&theme, block, prev, w, app.transcript.show_thinking);
        if let Some(label) = lead
            .as_deref()
            .filter(|_| blocks::starts_reply(block, prev))
        {
            blocks::speaker(&theme, label, &mut rendered);
        }
        lines.extend(rendered);
        prev = Some(block);
    }
    let h = usize::from(area.height);
    app.page = area.height.saturating_sub(2).max(1);
    let max_scroll = lines.len().saturating_sub(h);
    app.transcript.scroll = app.transcript.scroll.min(max_scroll);
    app.transcript.max_scroll = max_scroll;
    if app.transcript.scroll == 0 {
        app.transcript.unseen = false;
    }
    let end = lines.len().saturating_sub(app.transcript.scroll);
    let start = end.saturating_sub(h);
    let mut shown: Vec<Line<'static>> = lines[start..end].to_vec();
    if start > 0 && !shown.is_empty() {
        let hidden = starts
            .iter()
            .filter(|&&s| s < start + 1)
            .count()
            .saturating_sub(1)
            .max(1);
        let text = t!("tui:chat.scroll.olderHidden", count = hidden);
        shown[0] = rule(&theme, &text, w);
    }
    // 底部对齐：内容不满一屏时贴着输入区。
    let pad = h.saturating_sub(shown.len()) as u16;
    let rect = Rect::new(
        area.x + 1,
        area.y + pad,
        area.width.saturating_sub(1),
        area.height.saturating_sub(pad),
    );
    frame.render_widget(Paragraph::new(shown), rect);
    if app.transcript.scroll > 0 {
        let g = theme.glyphs();
        let tip = if app.transcript.unseen {
            format!(" {} {} ", g.down, t!("tui:chat.scroll.newContent"))
        } else {
            format!(" {} {} ", g.down, t!("tui:chat.scroll.backToBottom"))
        };
        let tw = width(&tip) as u16;
        let x = area.right().saturating_sub(tw);
        frame.render_widget(
            Paragraph::new(Span::styled(tip, theme.badge(Tone::Accent, Tone::OnAccent))),
            Rect::new(x, area.bottom().saturating_sub(1), tw, 1),
        );
    }
}
