//! 浮层：「/」命令与能力（§4.1，`png/09-slash.png`）、模型（§4.3，`png/11-model-picker.png`）。
//! F1 帮助在 `ui::help`。

mod mobile_beta_view;
mod mobile_pair_view;
mod mobile_panel;
mod mobile_prompt;
mod mobile_safety_prompt;
mod mobile_settings_view;
mod mode_picker;
mod model_picker;
mod oauth_qr;
mod oauth_view;
#[cfg(test)]
mod oauth_view_tests;
pub use mobile_panel::{mobile_hints, mobile_marker, mobile_panel};
pub use mobile_prompt::{pair_prompt_card, pair_prompt_hints};
pub use mobile_safety_prompt::{safety_key_card, safety_key_hints};
pub use mode_picker::mode_card;
pub use model_picker::model;
pub use oauth_qr::oauth_wants_qr;
pub use oauth_view::{oauth_hints, oauth_panel};

use ratatui::layout::Rect;
use ratatui::style::Modifier;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Clear, Paragraph};
use ratatui::Frame;

use super::cards::{keys_hint, Card};
use super::{fill, spans_width};
use crate::app::App;
use crate::commands::{desc_text, effort_label, COMMANDS};
use crate::models::{ModelPicker, Row as ModelRow};
use crate::slash::{Pick, Row, SlashMenu, TABS, TAB_COMMANDS};
use crate::text::{truncate, width};
use crate::theme::{Theme, Tone};

/// 名字一栏多宽。
const NAME_COL: usize = 26;
/// 浮层列表最多露几行。
const LIST_ROWS: usize = 18;
/// 模型浮层最高几行、左栏占比。
const MODEL_MAX_H: u16 = 24;
const MODEL_LEFT_PCT: u16 = 62;

/// 左右两段凑满一行。
pub(super) fn spread(
    mut left: Vec<Span<'static>>,
    right: Vec<Span<'static>>,
    w: usize,
) -> Line<'static> {
    let gap = w.saturating_sub(spans_width(&left) + spans_width(&right));
    left.push(Span::raw(" ".repeat(gap)));
    left.extend(right);
    Line::from(left)
}

pub fn slash_card(app: &App, menu: &SlashMenu, w: u16) -> Card {
    let theme = app.theme;
    let g = theme.glyphs();
    let caps = app.capabilities.clone().unwrap_or_default();
    let inner = usize::from(w).saturating_sub(4);
    let counts = menu.counts(&caps);
    let mut tabs = vec![Span::raw(" ")];
    for (i, (label, _)) in TABS.iter().enumerate() {
        let text = format!(" {} {} ", desc_text(label), counts[i]);
        tabs.push(if i == menu.tab {
            Span::styled(text, theme.badge(Tone::Accent, Tone::OnAccent))
        } else {
            Span::styled(text, theme.fg(Tone::Muted))
        });
        tabs.push(Span::raw(" "));
    }
    let tab_hint = vec![
        Span::styled(format!("Ctrl+{} ", g.arrows_lr), theme.bold(Tone::Muted)),
        Span::styled(t!("tui:chat.slash.switchTab"), theme.fg(Tone::Subtle)),
    ];
    let mut body = vec![spread(tabs, tab_hint, inner + 1), Line::default()];
    let mut focus = None;
    let mut index = 0;
    let mut first_header = true;
    for row in menu.rows(&caps) {
        match row {
            Row::Header {
                label,
                total,
                more,
                tab,
            } => {
                let mut right = Vec::new();
                if more > 0 {
                    let text = t!(
                        "tui:chat.slash.more",
                        count = more,
                        arrows = g.arrows_lr,
                        tab = desc_text(TABS[tab].0)
                    );
                    right.push(Span::styled(text, theme.fg(Tone::Subtle)));
                }
                if first_header && label == TABS[TAB_COMMANDS].0 {
                    let run = format!("   {}", t!("tui:chat.slash.enterRun"));
                    right.push(Span::styled(run, theme.bold(Tone::Muted)));
                }
                first_header = false;
                let left = vec![
                    Span::styled(format!(" {}", desc_text(label)), theme.bold(Tone::Muted)),
                    Span::styled(format!("  {total}"), theme.fg(Tone::Subtle)),
                ];
                body.push(spread(left, right, inner + 1));
            }
            Row::CapsRule => {
                let h = g.hline;
                let left = vec![
                    Span::styled(format!(" {h}{h} "), theme.fg(Tone::BorderDim)),
                    Span::styled(t!("tui:chat.slash.caps"), theme.bold(Tone::Muted)),
                    Span::styled(
                        format!("  {}", t!("tui:chat.slash.capsHint")),
                        theme.fg(Tone::Subtle),
                    ),
                ];
                let quote = t!("tui:chat.slash.enterQuote");
                body.push(spread(
                    left,
                    vec![Span::styled(quote, theme.bold(Tone::Muted))],
                    inner + 1,
                ));
            }
            Row::Item(pick) => {
                let here = index == menu.cursor;
                if here {
                    focus = Some(body.len());
                }
                index += 1;
                let bar = Span::styled(if here { g.bar } else { " " }, theme.fg(Tone::Accent));
                let (mut left, right) = item_spans(&theme, pick, &caps);
                left.insert(0, bar);
                let line = spread(left, right, inner + 1);
                body.push(if here {
                    fill(line, inner + 1, theme.selected())
                } else {
                    line
                });
            }
        }
    }
    if index == 0 {
        body.push(Line::from(Span::styled(
            format!(" {}", t!("tui:chat.slash.empty")),
            theme.fg(Tone::Subtle),
        )));
    }
    if body.len() > LIST_ROWS + 2 {
        let keep = focus.unwrap_or(0).max(LIST_ROWS + 1);
        body.truncate(keep + 1);
    }
    Card {
        tone: Tone::BorderDim,
        title: Line::from(Span::styled(
            format!(" / {} ", t!("tui:chat.slash.title")),
            theme.bold(Tone::Strong),
        )),
        right: Line::from(Span::styled(
            format!(" {} ", t!("tui:chat.slash.filterHint")),
            theme.fg(Tone::Subtle),
        )),
        bottom: Line::from(Span::styled(
            format!(" {} ", t!("tui:chat.slash.scopeHint")),
            theme.fg(Tone::Subtle),
        )),
        body,
        bg: Some(Tone::Surface),
        focus,
    }
}

fn item_spans(
    theme: &Theme,
    pick: Pick,
    caps: &[crate::slash::Capability],
) -> (Vec<Span<'static>>, Vec<Span<'static>>) {
    match pick {
        Pick::Command(i) => {
            let c = &COMMANDS[i];
            let name = format!("/{}", c.name);
            let args = if c.args.is_empty() {
                String::new()
            } else {
                // 参数提示也可能存语言键（如 `/focus`）。
                format!(" {}", crate::commands::desc_text(c.args))
            };
            let pad = NAME_COL.saturating_sub(width(&name) + width(&args));
            (
                vec![
                    Span::raw(" "),
                    Span::styled(name, theme.bold(Tone::Accent)),
                    Span::styled(args, theme.fg(Tone::Muted)),
                    Span::raw(" ".repeat(pad.max(1))),
                    Span::styled(crate::commands::desc_text(c.desc), theme.fg(Tone::Strong)),
                ],
                Vec::new(),
            )
        }
        Pick::Cap(i) => {
            let c = &caps[i];
            let (name_style, desc_style, note_tone) = if c.available {
                (theme.bold(Tone::Accent), theme.fg(Tone::Strong), Tone::Tool)
            } else {
                (
                    theme.fg(Tone::Subtle).add_modifier(Modifier::CROSSED_OUT),
                    theme.fg(Tone::Subtle),
                    Tone::Subtle,
                )
            };
            let name = truncate(&c.name, NAME_COL - 1);
            let pad = NAME_COL.saturating_sub(width(&name));
            (
                vec![
                    Span::raw(" "),
                    Span::styled(name, name_style),
                    Span::raw(" ".repeat(pad.max(1))),
                    Span::styled(truncate(&c.description, 40), desc_style),
                ],
                vec![Span::styled(
                    c.note.clone(),
                    // 「需浏览器授权」：能选，说明用灰字。
                    theme.fg(if c.note_muted {
                        Tone::Subtle
                    } else {
                        note_tone
                    }),
                )],
            )
        }
    }
}

// 能力管理面板（方案 C t1c；「浏览器」页签为纯终端支6b）。
mod manage_browser_view;
mod manage_panel;
mod manage_views;
pub use manage_panel::{manage_hints, manage_panel};

/// 删除 / 分叉对话的确认卡（对话管理，方案 C N2）。
mod threads_manage_view;
pub use threads_manage_view::manage_card;

// 下面三张卡只有团队版有（StablEdge Me 不编，me-strip [strip]；本文件是 [registry]）。
/// 删除办公室、团队、角色的确认卡（支3）。
#[cfg(not(feature = "me"))]
mod team_card_view;
#[cfg(not(feature = "me"))]
pub use team_card_view::team_card;
/// 企业内容合规检测的一次性说明卡（Q-314 §8）。
#[cfg(not(feature = "me"))]
mod audit_notice_view;
#[cfg(not(feature = "me"))]
pub use audit_notice_view::audit_notice_card;
/// 办公室输入框的 `@` 补全列表（支3）。
#[cfg(not(feature = "me"))]
mod team_mention_view;
#[cfg(not(feature = "me"))]
pub use team_mention_view::mention_card;

// 连接中心、渠道与插件管理（`/connect`，方案 C t1d）。
mod connect_channel_view;
mod connect_panel;
mod connect_wizard_view;
mod plugin_install_view;
mod plugin_manage_view;
pub use connect_panel::{connect_hints, connect_panel};

mod sync_panels_view;
pub use sync_panels_view::{draw_view, sync_panels, sync_panels_hints};

// `/git`、`/branches`（方案 C 支10a）。
mod git_view;
pub use git_view::{git_hints, git_panel};

/// 掩码输入凭据的卡（`/ssh`、`/im`，方案 C 支 9a）。
mod secret_prompt_view;
pub use secret_prompt_view::secret_card;

// `/recover`、`/reset-data`（方案 C 支5b）。
mod account_data_view;
pub use account_data_view::{account_data, account_data_hints};
