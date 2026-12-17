//! 输入框下面那行按键提示（随状态换）。

use super::*;
use crate::i18n::{t, tf};
use crate::mode::Mode;

/// 离开正在跑的 Complex 时占住运行状态行的一行确认（图形版是弹窗，终端压成一行）。
pub(super) fn mode_confirm_line(frame: &mut Frame, app: &App, target: Mode, area: Rect) {
    let theme = app.theme;
    let g = theme.glyphs();
    let label = target.label();
    let left = vec![
        Span::raw(" "),
        Span::styled(
            format!("{} {}", g.warn, t("chat:mode.switchFromComplex.title")),
            theme.bold(Tone::Warning),
        ),
        Span::styled("  ·  ", theme.fg(Tone::Subtle)),
        Span::styled(
            tf("tui:mode.leaveComplexShort", &[("mode", &label)]),
            theme.fg(Tone::Muted),
        ),
    ];
    let right = vec![
        Span::styled("Enter ", theme.bold(Tone::Muted)),
        Span::styled(
            format!("{}  ", t("chat:mode.switchFromComplex.confirm")),
            theme.fg(Tone::Subtle),
        ),
        Span::styled("Esc ", theme.bold(Tone::Muted)),
        Span::styled(
            format!("{} ", t("chat:mode.switchFromComplex.cancel")),
            theme.fg(Tone::Subtle),
        ),
    ];
    let room = usize::from(area.width);
    let used = crate::ui::spans_width(&left) + crate::ui::spans_width(&right);
    let mut spans = left;
    if used <= room {
        spans.push(Span::raw(" ".repeat(room - used)));
    }
    spans.extend(right);
    frame.render_widget(Paragraph::new(Line::from(spans)), area);
}

pub fn hint_line(frame: &mut Frame, app: &App, area: Rect) {
    let theme = app.theme;
    let g = theme.glyphs();
    if let Some((text, _)) = &app.flash {
        let line = Line::from(Span::styled(format!(" {text}"), theme.fg(Tone::Accent)));
        frame.render_widget(Paragraph::new(line), area);
        return;
    }
    // 手机配对 / 安全公钥确认卡盖在专注面板上面时，提示行归确认卡。
    let pair_prompt = app.mobile.card_open();
    if let Some(Overlay::Focus(panel)) = app.overlay.as_ref().filter(|_| !pair_prompt) {
        let owned = crate::ui::focus::hint_pairs(app, panel);
        let pairs: Vec<KeyPair> = owned
            .iter()
            .map(|(k, d)| (k.as_str(), d.as_str()))
            .collect();
        let line = hints(&theme, &pairs, None, area.width);
        frame.render_widget(Paragraph::new(line), area);
        return;
    }
    // 带语言键的说明先取出来（提示对借用 `&str`）。
    let pick = [
        t("tui:mode.picker.select"),
        t("tui:mode.picker.pick"),
        t("tui:mode.picker.apply"),
        t("tui:mode.picker.close"),
    ];
    let mode_hint = t("tui:mode.hintMode");
    let docked = app.transcript.docked_todo(app.turn.is_some()).is_some();
    let expand_hint = t(if docked {
        "tui:todo.hintExpand"
    } else {
        "tui:todo.hintTools"
    });
    let plan = app.plan_hints();
    let mobile_hints = match &app.overlay {
        _ if app.mobile.prompt.is_some() => crate::ui::overlays::pair_prompt_hints(&theme),
        _ if pair_prompt => crate::ui::overlays::safety_key_hints(),
        Some(Overlay::Mobile(panel)) => {
            crate::ui::overlays::mobile_hints(&theme, panel, &app.mobile)
        }
        Some(Overlay::OAuth(panel)) => crate::ui::overlays::oauth_hints(&theme, panel),
        Some(Overlay::Manage(panel)) => crate::ui::overlays::manage_hints(&theme, panel),
        Some(Overlay::Connect(panel)) => crate::ui::overlays::connect_hints(&theme, panel),
        Some(Overlay::SyncPanels(panel)) => crate::ui::overlays::sync_panels_hints(&theme, panel),
        Some(Overlay::Git(panel)) => crate::ui::overlays::git_hints(&theme, panel),
        Some(Overlay::AccountData(panel)) => crate::ui::overlays::account_data_hints(&theme, panel),
        Some(Overlay::Memory(panel)) => panel.view(theme.glyphs()).hints,
        #[cfg(feature = "me")]
        Some(Overlay::MeModels(panel)) => panel.view(theme.glyphs()).hints,
        _ => Vec::new(),
    };
    let (pairs, right): (Vec<KeyPair>, Option<KeyPair>) = match (&app.overlay, app.prompts.front())
    {
        // 手机配对确认卡开着时按键都归它（`keys.rs` 最先交给它）。
        _ if pair_prompt => (
            mobile_hints
                .iter()
                .map(|(k, d)| (k.as_str(), d.as_str()))
                .collect(),
            None,
        ),
        (Some(Overlay::Slash(_)), _) => {
            let mut v = vec![
                (g.arrows_ud, "tui:common.keys.select"),
                ("Enter", "tui:chat.hint.runOrQuote"),
                ("Tab", "tui:chat.hint.switchCategory"),
            ];
            if crate::manage::available() {
                v.push(("Ctrl+E", "tui:manage.hint.key"));
            }
            v.push(("Esc", "tui:common.keys.close"));
            (v, None)
        }
        // 办公室的 `@` 补全（不占 `Overlay`，见 `team::mention`）。
        (None, _) if app.mention_open() => (
            vec![
                (g.arrows_ud, "tui:common.keys.select"),
                ("Enter", "tui:team.mention.pick"),
                ("Esc", "tui:common.keys.close"),
            ],
            None,
        ),
        (Some(Overlay::Model(_)), _) => (
            vec![
                (g.arrows_ud, "tui:common.keys.select"),
                (g.arrows_lr, "tui:chat.model.effort"),
                ("Enter", "tui:common.keys.apply"),
                ("tui:common.keys.type", "tui:common.keys.filter"),
                ("Esc", "tui:common.keys.cancel"),
            ],
            None,
        ),
        (Some(Overlay::Mode(_)), _) => (
            vec![
                (g.arrows_ud, pick[0].as_str()),
                (MODE_PICK_KEYS, pick[1].as_str()),
                ("Enter", pick[2].as_str()),
                ("Esc", pick[3].as_str()),
            ],
            None,
        ),
        (Some(Overlay::Help), _) => (vec![("Esc", "tui:chat.hint.backToChat")], None),
        (Some(Overlay::ThreadsManage(card)), _) => (card.keys(), None),
        (Some(Overlay::Secret(prompt)), _) => (prompt.keys(), None),
        #[cfg(not(feature = "me"))]
        (Some(Overlay::Team(card)), _) => (card.keys(), None),
        #[cfg(not(feature = "me"))]
        (Some(Overlay::AuditNotice(_)), _) => (crate::team_gate::AuditCard::KEYS.to_vec(), None),
        (
            Some(
                Overlay::Mobile(_)
                | Overlay::OAuth(_)
                | Overlay::Manage(_)
                | Overlay::Connect(_)
                | Overlay::SyncPanels(_)
                | Overlay::Git(_)
                | Overlay::AccountData(_)
                | Overlay::Memory(_),
            ),
            _,
        ) => (
            mobile_hints
                .iter()
                .map(|(k, d)| (k.as_str(), d.as_str()))
                .collect(),
            None,
        ),
        #[cfg(feature = "me")]
        (Some(Overlay::MeModels(_)), _) => (
            mobile_hints
                .iter()
                .map(|(k, d)| (k.as_str(), d.as_str()))
                .collect(),
            None,
        ),
        (None, Some(Prompt::Approval(a))) if !app.card_folded => {
            let mut v = vec![
                ("Y", "tui:chat.approval.allowOnce"),
                ("A", "tui:chat.hint.allowSameKind"),
            ];
            if a.turn_wide {
                v.push(("T", "tui:chat.hint.allowTurn"));
            }
            v.extend([
                ("N", "tui:chat.approval.deny"),
                ("Ctrl+O", "tui:chat.hint.fullContent"),
                ("PgUp", "tui:chat.hint.scrollBack"),
            ]);
            (v, None)
        }
        (None, Some(Prompt::Question(_))) if !app.card_folded => (
            vec![
                (g.arrows_ud, "tui:common.keys.select"),
                ("Enter", "tui:common.keys.confirm"),
                ("1-9", "tui:common.keys.pick"),
                ("Tab", "tui:chat.question.next"),
                ("Esc", "tui:chat.question.skip"),
            ],
            None,
        ),
        // 方案卡拿着焦点（`App::focused_plan`）：只列方案键。
        (None, None) if plan.is_some() => (
            plan.iter()
                .flatten()
                .map(|(k, d)| (*k, d.as_str()))
                .collect(),
            None,
        ),
        _ => {
            let right = if app.turn.is_some() {
                ("Ctrl+C", "tui:chat.hint.abort")
            } else {
                ("F1", "tui:common.keys.help")
            };
            (
                vec![
                    ("Enter", "tui:chat.hint.send"),
                    ("Ctrl+J", "tui:chat.hint.newline"),
                    ("/", "tui:chat.slash.title"),
                    (MODEL_KEY, "tui:chat.model.title"),
                    (MODE_KEY, mode_hint.as_str()),
                    ("Ctrl+T", "tui:chat.thinking"),
                    ("Ctrl+O", expand_hint.as_str()),
                    ("Ctrl+L", "tui:chat.hint.threads"),
                ],
                Some(right),
            )
        }
    };
    frame.render_widget(
        Paragraph::new(hints(&theme, &pairs, right, area.width)),
        area,
    );
}
