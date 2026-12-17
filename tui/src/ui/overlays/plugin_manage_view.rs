//! 插件管理面板的内容：已装插件（启停状态、版本、内置标记），卸载 / 替换前的确认，
//! 和按 `A` 打开的本机包路径输入行。

use ratatui::text::{Line, Span};

use super::connect_panel::{check, row, styled, PAD, SEP};
use super::mobile_panel::note;
use crate::connect::plugins::{Confirm, PluginItem, PluginManage};
use crate::i18n::{t, tf};
use crate::protocol::connect::PLUGIN_DISABLED;
use crate::text::truncate;
use crate::theme::{Theme, Tone};

/// 插件名一栏最多多宽（显示格数）。
const NAME_COL: usize = 32;
/// 输入行末尾的光标。
pub(super) const CARET: &str = "_";

fn status(theme: &Theme, item: &PluginItem) -> Span<'static> {
    if item.enabled() {
        styled(t("tui:plugin.manage.statusEnabled"), theme, Tone::Success)
    } else if item.status.is_empty() || item.status == PLUGIN_DISABLED {
        styled(t("tui:plugin.manage.statusDisabled"), theme, Tone::Subtle)
    } else {
        let text = tf("tui:plugin.manage.statusOther", &[("status", &item.status)]);
        styled(text, theme, Tone::Warning)
    }
}

/// 返回各行和光标所在项的最后一行。
pub(super) fn lines(theme: &Theme, panel: &PluginManage, w: usize) -> (Vec<Line<'static>>, usize) {
    let mut out = vec![Line::default()];
    let mut focus = 0;
    if panel.items.is_empty() {
        out.extend(note(theme, &t("tui:plugin.manage.empty"), Tone::Subtle, w));
    }
    for (i, item) in panel.items.iter().enumerate() {
        let mut left = vec![
            check(theme, item.enabled()),
            Span::raw(" "),
            Span::styled(truncate(&item.name, NAME_COL), theme.bold(Tone::Strong)),
        ];
        if !item.version.is_empty() {
            left.push(styled(format!("{SEP}{}", item.version), theme, Tone::Muted));
        }
        if item.builtin {
            left.push(styled(
                format!("{SEP}{}", t("tui:plugin.manage.builtin")),
                theme,
                Tone::Subtle,
            ));
        }
        let right = vec![status(theme, item), Span::raw(" ")];
        out.push(row(theme, panel.cursor == i, left, right, w));
        out.extend(confirm_lines(theme, panel, item, w));
        if panel.cursor == i {
            focus = out.len() - 1;
        }
    }
    if let Some(path) = &panel.path {
        out.push(Line::default());
        out.push(Line::from(vec![
            Span::raw(PAD),
            Span::styled(t("tui:plugin.manage.pathLabel"), theme.bold(Tone::Strong)),
            Span::raw(" "),
            styled(format!("{path}{CARET}"), theme, Tone::Accent),
        ]));
        out.extend(note(
            theme,
            &t("tui:plugin.manage.pathHint"),
            Tone::Subtle,
            w,
        ));
        focus = out.len() - 1;
    }
    (out, focus)
}

/// 这一项正在等确认时，确认的说明（卸载可选连数据一起删；启用撞上顶栏分区要不要替换）。
fn confirm_lines(
    theme: &Theme,
    panel: &PluginManage,
    item: &PluginItem,
    w: usize,
) -> Vec<Line<'static>> {
    let name = [("name", item.name.as_str())];
    match &panel.confirm {
        Some(Confirm::Uninstall { id, purge }) if *id == item.id => {
            let mut out = note(
                theme,
                &tf("tui:plugin.manage.uninstallTitle", &name),
                Tone::Warning,
                w,
            );
            out.push(Line::from(vec![
                Span::raw(PAD.repeat(2)),
                check(theme, *purge),
                Span::raw(" "),
                styled(t("tui:plugin.manage.purge"), theme, Tone::Muted),
            ]));
            out
        }
        Some(Confirm::Replace { id }) if *id == item.id => note(
            theme,
            &tf("tui:plugin.manage.replaceTitle", &name),
            Tone::Warning,
            w,
        ),
        _ => Vec::new(),
    }
}
