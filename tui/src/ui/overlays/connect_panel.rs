//! 连接类浮层（`/connect`）：插件管理、插件安装、连接中心（总览 / 渠道 / 新建账号向导）。
//! 占满对话区（同 `/mobile`）；各面板的内容在 `plugin_*_view.rs`、`connect_*_view.rs`，
//! 这里画框、标题、底边按键说明，以及几处共用的小件（光标行、勾选框、权限档名）。

use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Clear, Paragraph};
use ratatui::Frame;

use super::spread;
use super::{connect_channel_view, connect_wizard_view, plugin_install_view, plugin_manage_view};
use crate::app::App;
use crate::connect::center::{Center, Tab};
use crate::connect::plugins::{Confirm, PluginManage};
use crate::connect::wizard::{Stage, Wizard};
use crate::connect::ConnectOverlay;
use crate::i18n::{t, tf};
use crate::protocol::connect::PERMISSIONS;
use crate::theme::{Theme, Tone};
use crate::ui::fill;

/// 文字行缩进。
pub(super) const PAD: &str = "  ";
/// 同一行里几段之间。
pub(super) const SEP: &str = " · ";
/// 权限档的显示名，与 [`PERMISSIONS`] 一一对应。
const PERMISSION_KEYS: [&str; 3] = [
    "tui:connect.permission.readOnly",
    "tui:connect.permission.workspaceWrite",
    "tui:connect.permission.full",
];
/// 确认类按键（各面板共用）。
const YES_KEYS: &str = "Enter / Y";

pub(super) fn styled(text: impl Into<String>, theme: &Theme, tone: Tone) -> Span<'static> {
    Span::styled(text.into(), theme.fg(tone))
}

/// 能停光标的一行：左边竖条，选中时整行底色。
pub(super) fn row(
    theme: &Theme,
    here: bool,
    left: Vec<Span<'static>>,
    right: Vec<Span<'static>>,
    w: usize,
) -> Line<'static> {
    let bar = if here { theme.glyphs().bar } else { " " };
    let mut spans = vec![styled(bar, theme, Tone::Accent), Span::raw(" ")];
    spans.extend(left);
    let line = spread(spans, right, w);
    if here {
        fill(line, w, theme.selected())
    } else {
        line
    }
}

pub(super) fn check(theme: &Theme, on: bool) -> Span<'static> {
    let g = theme.glyphs();
    styled(
        if on { g.check_on } else { g.check_off },
        theme,
        Tone::Accent,
    )
}

/// 权限档的显示名；不认识的原样。
pub(super) fn permission_label(permission: &str) -> String {
    PERMISSIONS
        .iter()
        .position(|p| *p == permission)
        .map_or_else(|| permission.to_owned(), |i| t(PERMISSION_KEYS[i]))
}

/// 光标所在行露在可见区里。
pub(super) fn scrolled(frame: &mut Frame, lines: Vec<Line<'static>>, focus: usize, area: Rect) {
    let h = usize::from(area.height);
    let skip = (focus + 2)
        .saturating_sub(h)
        .min(lines.len().saturating_sub(h));
    frame.render_widget(Paragraph::new(lines[skip..].to_vec()), area);
}

fn title(panel: &ConnectOverlay) -> String {
    match panel {
        ConnectOverlay::Plugins(_) => t("tui:plugin.manage.title"),
        ConnectOverlay::Install(p) => tf(
            "tui:manage.install.previewTitle",
            &[("name", &p.preview.name)],
        ),
        ConnectOverlay::Center(Center {
            wizard: Some(wizard),
            ..
        }) => match wizard.scan().filter(|scan| scan.account_id.is_some()) {
            Some(_) => t("tui:connect.wizard.reauthTitle"),
            None => t("tui:connect.wizard.title"),
        },
        ConnectOverlay::Center(_) => t("tui:connect.title"),
    }
}

pub fn connect_panel(frame: &mut Frame, app: &App, panel: &ConnectOverlay, body: Rect) {
    let theme = app.theme;
    let area = Rect::new(1, body.y, body.width.saturating_sub(2), body.height);
    let hints = connect_hints(&theme, panel);
    let pairs: Vec<(&str, &str)> = hints
        .iter()
        .map(|(k, d)| (k.as_str(), d.as_str()))
        .collect();
    let block = theme
        .bordered(Tone::BorderDim)
        .style(theme.bg(Tone::Surface))
        .title(Span::styled(
            format!(" {} ", title(panel)),
            theme.bold(Tone::Strong),
        ))
        .title_bottom(crate::ui::cards::keys_hint(&theme, &pairs));
    let inner = block.inner(area);
    frame.render_widget(Clear, area);
    frame.render_widget(block, area);
    let w = usize::from(inner.width);
    let (lines, focus) = match panel {
        ConnectOverlay::Plugins(p) => plugin_manage_view::lines(&theme, p, w),
        ConnectOverlay::Install(p) => plugin_install_view::lines(&theme, p, w),
        ConnectOverlay::Center(center) => match &center.wizard {
            Some(wizard) => return connect_wizard_view::draw(frame, &theme, wizard, inner),
            None => connect_channel_view::lines(&theme, center, w),
        },
    };
    scrolled(frame, lines, focus, inner);
}

/// 底边与提示行用的按键说明（随面板状态换）。
pub fn connect_hints(theme: &Theme, panel: &ConnectOverlay) -> Vec<(String, String)> {
    let g = theme.glyphs();
    let keys: Vec<(&str, &str)> = match panel {
        ConnectOverlay::Plugins(p) => plugin_hints(p, g.arrows_ud),
        ConnectOverlay::Install(p) if p.confirming => vec![
            (YES_KEYS, "tui:common.keys.confirm"),
            ("Esc", "tui:common.keys.cancel"),
        ],
        ConnectOverlay::Install(_) => vec![
            (g.arrows_ud, "tui:common.keys.select"),
            ("Space", "tui:common.keys.switch"),
            ("Enter", "tui:plugin.install.hint.install"),
            ("Esc", "tui:common.keys.close"),
        ],
        ConnectOverlay::Center(center) => match &center.wizard {
            Some(wizard) => wizard_hints(wizard, g.arrows_ud, g.arrows_lr),
            None => center_hints(center, g.arrows_ud),
        },
    };
    keys.into_iter()
        .map(|(k, d)| (k.to_owned(), t(d)))
        .collect()
}

fn plugin_hints(panel: &PluginManage, arrows: &'static str) -> Vec<(&'static str, &'static str)> {
    if panel.path.is_some() {
        return vec![
            ("Enter", "tui:plugin.manage.hint.preview"),
            ("Esc", "tui:common.keys.cancel"),
        ];
    }
    match &panel.confirm {
        Some(Confirm::Uninstall { .. }) => vec![
            (YES_KEYS, "tui:plugin.manage.hint.uninstall"),
            ("P", "tui:plugin.manage.hint.purge"),
            ("Esc", "tui:common.keys.cancel"),
        ],
        Some(Confirm::Replace { .. }) => vec![
            (YES_KEYS, "tui:plugin.manage.hint.replace"),
            ("Esc", "tui:common.keys.cancel"),
        ],
        None => vec![
            (arrows, "tui:common.keys.select"),
            ("Enter", "tui:plugin.manage.hint.toggle"),
            ("D", "tui:plugin.manage.hint.uninstall"),
            ("A", "tui:plugin.manage.hint.add"),
            ("Esc", "tui:common.keys.close"),
        ],
    }
}

fn center_hints(center: &Center, arrows: &'static str) -> Vec<(&'static str, &'static str)> {
    if center.confirm_delete.is_some() {
        return vec![
            (YES_KEYS, "tui:connect.channel.hint.delete"),
            ("Esc", "tui:common.keys.cancel"),
        ];
    }
    let mut keys = Vec::new();
    if center.tab == Tab::Channels {
        keys.extend([
            (arrows, "tui:common.keys.select"),
            ("Enter", "tui:connect.channel.hint.activate"),
            ("R", "tui:connect.channel.hint.rescan"),
            ("D", "tui:connect.channel.hint.delete"),
            ("I", "tui:connect.channel.hint.ignore"),
        ]);
    }
    keys.extend([
        ("Tab", "tui:common.keys.switch"),
        ("Esc", "tui:common.keys.close"),
    ]);
    keys
}

fn wizard_hints(
    wizard: &Wizard,
    arrows: &'static str,
    sideways: &'static str,
) -> Vec<(&'static str, &'static str)> {
    match &wizard.stage {
        Stage::Provider { .. } => vec![
            (arrows, "tui:common.keys.select"),
            ("Enter", "tui:connect.wizard.hint.next"),
            ("Esc", "tui:common.keys.close"),
        ],
        Stage::Form(_) => vec![
            (arrows, "tui:common.keys.select"),
            (sideways, "tui:connect.wizard.hint.permission"),
            ("Enter", "tui:connect.wizard.hint.next"),
            ("Esc", "tui:connect.wizard.hint.back"),
        ],
        Stage::Scan(scan) if scan.identity_changed => vec![
            (YES_KEYS, "tui:connect.wizard.hint.replace"),
            ("Esc", "tui:common.keys.cancel"),
        ],
        Stage::Scan(scan) if scan.verify.is_some() => vec![
            ("Enter", "tui:connect.wizard.hint.sendCode"),
            ("Esc", "tui:common.keys.cancel"),
        ],
        Stage::Scan(scan) if scan.poll.is_none() => vec![
            ("R", "tui:connect.wizard.hint.retry"),
            ("Esc", "tui:common.keys.close"),
        ],
        Stage::Scan(_) => vec![("Esc", "tui:common.keys.cancel")],
    }
}
