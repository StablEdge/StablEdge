//! [`SettingsPanel`] 的画法：列表、确认卡与输入框的脚注、按键提示（状态与按键在 [`super::panel`]）。

use super::panel::SettingsPanel;
use super::{prompt_supplement, shown, subagent_ws, Edit, Item};
use crate::i18n::t;
use crate::sync_panels::form::{confirm_hints, form_hints, tail_hints};
use crate::sync_panels::{Row, View};
use crate::theme::{Glyphs, Tone};

impl SettingsPanel {
    pub fn view(&self, g: &Glyphs) -> View {
        let items = self.items();
        let rows: Vec<Row> = items.iter().map(row).collect();
        let footer = match (&self.confirm, &self.form) {
            (Some(confirm), _) => {
                let mut out: Vec<(String, Tone)> = confirm
                    .lines
                    .iter()
                    .map(|line| (line.clone(), Tone::Warning))
                    .collect();
                out.push((t("tui:syncPanels.confirmHint"), Tone::Subtle));
                out
            }
            (None, Some(form)) => form.footer(),
            (None, None) => Vec::new(),
        };
        View {
            title: self.section.title(),
            tabs: Vec::new(),
            banner: self.banner.clone(),
            cursor: (!rows.is_empty()).then_some(self.cursor),
            rows,
            empty: t("tui:settingsEdit.empty"),
            footer,
            hints: self.hints(items.get(self.cursor), g),
        }
    }

    fn hints(&self, item: Option<&Item>, g: &Glyphs) -> Vec<(String, String)> {
        if self.confirm.is_some() {
            return confirm_hints();
        }
        if self.form.is_some() {
            return form_hints();
        }
        let keys: &[(&str, &str)] = match item.map(|item| (&item.edit, item.value.is_null())) {
            Some((Edit::Toggle | Edit::Member(_), _)) => {
                &[("Enter", "tui:settingsEdit.hint.toggle")]
            }
            Some((Edit::Count { .. } | Edit::OptionalCount { .. }, _)) => {
                &[("Enter", "tui:settingsEdit.hint.edit")]
            }
            Some((Edit::Lines(_), _)) => &[("Enter", "tui:settingsEdit.hint.editor")],
            Some((Edit::Choice(_), _)) => &[("Enter", "tui:settingsEdit.hint.cycle")],
            Some((Edit::Prompt, true)) => &[("Enter", "tui:settingsEdit.hint.editor")],
            Some((Edit::Prompt, false)) => &[
                ("Enter", "tui:settingsEdit.hint.editor"),
                ("Space", "tui:settingsEdit.hint.enable"),
                ("D", "tui:settingsEdit.hint.clear"),
            ],
            None => &[],
        };
        let mut out = vec![(g.arrows_ud.to_owned(), "tui:common.keys.select".to_owned())];
        out.extend(keys.iter().map(|(k, d)| ((*k).to_owned(), (*d).to_owned())));
        out.extend(tail_hints());
        out
    }
}

/// 一项一行：左边名字，右边当前值（提示词补充写状态和字数，列表写条数，留空为不限的数写「不限」）。
fn row(item: &Item) -> Row {
    let unlimited = matches!(item.edit, Edit::OptionalCount { .. }) && item.value.is_null();
    let right = match item.edit {
        Edit::Prompt => prompt_supplement::summary(item),
        Edit::Lines(_) => subagent_ws::summary(item).unwrap_or_else(|| shown(&item.value)),
        Edit::OptionalCount { .. } if unlimited => t("tui:settingsEdit.value.unlimited"),
        Edit::Toggle
        | Edit::Count { .. }
        | Edit::OptionalCount { .. }
        | Edit::Choice(_)
        | Edit::Member(_) => shown(&item.value),
    };
    let tone = if item.value.is_null() && !unlimited {
        Tone::Subtle
    } else {
        Tone::Strong
    };
    Row::item(item.label.clone(), right, tone)
}
