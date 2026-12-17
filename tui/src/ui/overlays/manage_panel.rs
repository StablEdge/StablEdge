//! `/manage` 能力管理面板（占满对话区，同 `/mobile`）：上面一排页签（带数），下面一项一行
//! （勾选、名字、标签、版本、来源、状态说明），光标所在项下面一行是宿主给的动作，选中的高亮。
//! 子视图在 [`super::manage_views`]。
//!
//! 页签：技能、插件、MCP、CLI、浏览器（宿主支持时）、更多；插件页签和「更多」开头是去别的支面板的跳转行。

use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Clear, Paragraph};
use ratatui::Frame;

use super::manage_views::view_lines;
use super::mobile_panel::note;
use super::spread;
use crate::app::App;
use crate::i18n::t;
use crate::manage::{ManageOverlay, ManagePanel, Row, Tab, View, TABS};
use crate::protocol::manage::Item;
use crate::text::truncate;
use crate::theme::{Theme, Tone};
use crate::ui::fill;

/// 名字一栏最多多宽（显示格数）。
const NAME_MAX: usize = 32;
/// 标签之间、右侧各段之间。
const SEP: &str = " · ";
/// 动作行缩进。
const ACTION_PAD: &str = "     ";
/// 动作显示名的语言键前缀（`tui:manage.action.<动作名>`）。
const ACTION_KEY_PREFIX: &str = "tui:manage.action.";

fn styled(text: impl Into<String>, theme: &Theme, tone: Tone) -> Span<'static> {
    Span::styled(text.into(), theme.fg(tone))
}

/// 底边与提示行用的按键说明（随子视图换）。
pub fn manage_hints(theme: &Theme, overlay: &ManageOverlay) -> Vec<(String, String)> {
    let ManageOverlay::Panel(panel) = overlay;
    let g = theme.glyphs();
    let pair = |k: &str, d: &str| (k.to_owned(), t(d));
    let back = pair("Esc", "tui:manage.hint.back");
    let select = pair(g.arrows_ud, "tui:common.keys.select");
    let yes_no = vec![
        pair("Enter / Y", "tui:manage.confirm.yes"),
        pair("Esc", "tui:manage.confirm.no"),
    ];
    match &panel.view {
        View::List => {
            let mut hints = vec![
                select,
                pair("Tab", "tui:manage.hint.tab"),
                pair(g.arrows_lr, "tui:manage.hint.action"),
                pair("Enter", "tui:manage.hint.run"),
                pair("Space", "tui:manage.hint.toggle"),
                pair("R", "tui:manage.hint.refresh"),
            ];
            if panel.tab == Tab::Mcp && panel.can_config {
                hints.push(pair("N", "tui:manage.hint.newMcp"));
            }
            hints.push(pair("Esc", "tui:common.keys.close"));
            hints
        }
        View::Confirm(_) => yes_no,
        View::Text { .. } => vec![pair(g.arrows_ud, "tui:manage.hint.scroll"), back],
        View::Tools { tools, .. } => {
            let mut hints = vec![select, pair("Space", "tui:manage.hint.toggle")];
            if tools.iter().any(|tool| tool.pending) {
                hints.push(pair("A", "tui:manage.hint.acceptTools"));
            }
            hints.push(back);
            hints
        }
        View::Secrets(view) if view.confirm_delete => yes_no,
        View::Secrets(view) if view.input.is_some() => vec![
            pair("Enter", "tui:manage.hint.save"),
            pair("Esc", "tui:common.keys.cancel"),
        ],
        View::Secrets(_) => vec![
            select,
            pair("Enter", "tui:manage.hint.setSecret"),
            pair("D", "tui:manage.hint.deleteSecret"),
            back,
        ],
        View::Form(_) => vec![
            pair("Tab", "tui:manage.hint.field"),
            pair(g.arrows_lr, "tui:manage.hint.transport"),
            pair("Enter", "tui:manage.hint.save"),
            back,
        ],
        View::Setup { .. } => vec![pair("Enter", "tui:manage.hint.continueLogin"), back],
        View::InstallPath(_) => vec![pair("Enter", "tui:manage.hint.install"), back],
        View::Browser(view) => super::manage_browser_view::hints(theme, view),
    }
}

pub fn manage_panel(frame: &mut Frame, app: &App, overlay: &ManageOverlay, body: Rect) {
    let ManageOverlay::Panel(panel) = overlay;
    let theme = app.theme;
    let area = Rect::new(1, body.y, body.width.saturating_sub(2), body.height);
    let hints = manage_hints(&theme, overlay);
    let pairs: Vec<(&str, &str)> = hints
        .iter()
        .map(|(k, d)| (k.as_str(), d.as_str()))
        .collect();
    let block = theme
        .bordered(Tone::BorderDim)
        .style(theme.bg(Tone::Surface))
        .title(Span::styled(
            format!(" {} ", t("tui:manage.title")),
            theme.bold(Tone::Strong),
        ))
        .title_bottom(crate::ui::cards::keys_hint(&theme, &pairs));
    let inner = block.inner(area);
    frame.render_widget(Clear, area);
    frame.render_widget(block, area);
    let w = usize::from(inner.width);
    let (lines, focus) =
        view_lines(&theme, panel, w).unwrap_or_else(|| list_lines(&theme, panel, w));
    let h = usize::from(inner.height);
    let skip = (focus + 2)
        .saturating_sub(h)
        .min(lines.len().saturating_sub(h));
    frame.render_widget(Paragraph::new(lines[skip..].to_vec()), inner);
}

/// 页签一行：当前页签高亮，列项的页签带数；不显示的页签不画。
pub(super) fn tab_line(theme: &Theme, panel: &ManagePanel) -> Line<'static> {
    let mut spans = vec![Span::raw(" ")];
    for tab in TABS.into_iter().filter(|tab| tab.shown()) {
        let label = t(tab.label());
        let text = match tab.kind() {
            Some(_) => format!(" {label} {} ", panel.count(tab)),
            None => format!(" {label} "),
        };
        spans.push(if tab == panel.tab {
            Span::styled(text, theme.badge(Tone::Accent, Tone::OnAccent))
        } else {
            styled(text, theme, Tone::Muted)
        });
        spans.push(Span::raw(" "));
    }
    Line::from(spans)
}

/// 列表：页签、跳转行 / 新建、各项；返回各行和光标所在项的最后一行。
fn list_lines(theme: &Theme, panel: &ManagePanel, w: usize) -> (Vec<Line<'static>>, usize) {
    let g = theme.glyphs();
    let mut lines = vec![tab_line(theme, panel), Line::default()];
    let mut focus = 0;
    let rows = panel.rows();
    if rows.is_empty() {
        lines.extend(note(theme, &t("tui:manage.empty"), Tone::Subtle, w));
    }
    for (index, row) in rows.into_iter().enumerate() {
        let here = index == panel.cursor;
        let bar = styled(if here { g.bar } else { " " }, theme, Tone::Accent);
        let (left, right) = match row {
            Row::Jump(jump) => (
                vec![
                    styled(format!(" {} ", g.expand), theme, Tone::Accent),
                    Span::styled(t(jump.label()), theme.bold(Tone::Accent)),
                ],
                Vec::new(),
            ),
            Row::NewMcp => (
                vec![
                    styled(" + ", theme, Tone::Accent),
                    Span::styled(t("tui:manage.newMcp"), theme.bold(Tone::Accent)),
                ],
                Vec::new(),
            ),
            Row::Item(i) => match panel.items.get(i) {
                Some(item) => item_spans(theme, item),
                None => continue,
            },
        };
        let mut spans = vec![bar];
        spans.extend(left);
        let line = spread(spans, right, w);
        lines.push(if here {
            fill(line, w, theme.selected())
        } else {
            line
        });
        if let Row::Item(i) = row {
            if let Some(item) = panel.items.get(i) {
                item_details(theme, panel, item, here, w, &mut lines);
            }
        }
        if here {
            focus = lines.len() - 1;
        }
    }
    (lines, focus)
}

/// 一项：勾选、名字、标签；右边版本、来源。
fn item_spans(theme: &Theme, item: &Item) -> (Vec<Span<'static>>, Vec<Span<'static>>) {
    let g = theme.glyphs();
    let mark = if item.enabled {
        g.check_on
    } else {
        g.check_off
    };
    let name_tone = if item.state_text.is_empty() {
        Tone::Strong
    } else {
        Tone::Subtle
    };
    let mut left = vec![
        Span::raw(" "),
        styled(mark, theme, Tone::Accent),
        Span::raw(" "),
        Span::styled(truncate(&item.name, NAME_MAX), theme.bold(name_tone)),
    ];
    if !item.tags.is_empty() {
        let tags: Vec<String> = item.tags.iter().map(|tag| t(tag)).collect();
        left.push(styled(format!("  {}", tags.join(SEP)), theme, Tone::Tool));
    }
    let right: Vec<&str> = [item.version.as_str(), item.source.as_str()]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect();
    let right = if right.is_empty() {
        Vec::new()
    } else {
        vec![styled(format!("{} ", right.join(SEP)), theme, Tone::Subtle)]
    };
    (left, right)
}

/// 项下面的说明：不可用的原因总是显示；光标所在项再显示描述和动作（选中的高亮）。
fn item_details(
    theme: &Theme,
    panel: &ManagePanel,
    item: &Item,
    here: bool,
    w: usize,
    lines: &mut Vec<Line<'static>>,
) {
    if !item.state_text.is_empty() {
        lines.extend(note(theme, &item.state_text, Tone::Warning, w));
    }
    if !here {
        return;
    }
    if !item.description.is_empty() {
        lines.extend(note(theme, &item.description, Tone::Muted, w));
    }
    if item.actions.is_empty() {
        return;
    }
    let mut spans = vec![Span::raw(ACTION_PAD)];
    for (i, action) in item.actions.iter().enumerate() {
        let text = format!(" {} ", t(&format!("{ACTION_KEY_PREFIX}{action}")));
        spans.push(if i == panel.action {
            Span::styled(text, theme.badge(Tone::Accent, Tone::OnAccent))
        } else {
            styled(text, theme, Tone::Muted)
        });
        spans.push(Span::raw(" "));
    }
    lines.push(Line::from(spans));
}
