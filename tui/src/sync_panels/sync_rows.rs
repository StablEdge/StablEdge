//! `/sync` 面板的画面数据：页签、各行、确认 / 输入区、按键说明（照 [`View`] 交给渲染层）。
//! 平台、来源的名字原样显示宿主给的取值，不在这里写死任何平台名。

use serde_json::Value;

use super::form::{confirm_hints, error_banner, form_hints, tail_hints};
use super::sync_options::option_keys;
use super::sync_panel::{Item, SyncPanel, SyncTab, TargetPicker};
use super::sync_platforms::{names, BINDING, CREDENTIAL_FIELDS, STORED_FIELDS};
use super::{label_or_raw, s, Row, View};
use crate::i18n::{t, tf};
use crate::protocol::sync::fields as f;
use crate::theme::{Glyphs, Tone};

/// 一行右侧几段状态之间的分隔。
pub const SEP: &str = " · ";
/// 条目里的字段（camelCase，同图形版 DTO）。
const AVAILABLE: &str = "available";
const FAILED_OUTBOX: &str = "failedOutbox";
const PENDING_OUTBOX: &str = "pendingOutbox";
const LAST_ERROR_CODE: &str = "lastErrorCode";
const EXTERNAL_ID: &str = "externalId";
const DETAIL: &str = "detail";
const AT: &str = "at";
const KIND: &str = "kind";
const LAST_PULL_AT: &str = "lastPullAt";
const PULL_FAILURES: &str = "pullFailures";
const PAUSED_AUTH: &str = "pausedAuth";
const LABEL: &str = "label";

fn tab_key(tab: SyncTab) -> &'static str {
    match tab {
        SyncTab::Platforms => "tui:sync.tab.platforms",
        SyncTab::Intake => "tui:sync.tab.intake",
        SyncTab::Sources => "tui:sync.tab.sources",
    }
}

/// 开 / 关两个字。
pub fn on_off(on: bool) -> String {
    t(if on {
        "tui:syncPanels.on"
    } else {
        "tui:syncPanels.off"
    })
}

fn n(value: &Value) -> i64 {
    value.as_i64().unwrap_or(0)
}

impl SyncPanel {
    pub fn view(&self, g: &Glyphs) -> View {
        let tabs = self
            .tabs
            .iter()
            .map(|tab| (t(tab_key(*tab)), *tab == self.tab))
            .collect();
        let types = self
            .options
            .as_ref()
            .and_then(|editing| editing.types.as_ref());
        let (rows, cursor) = match (types, &self.picker) {
            (Some(picker), _) => picker_rows("tui:sync.options.typesTitle", picker),
            (None, Some(picker)) => picker_rows("tui:sync.targets.title", picker),
            (None, None) => self.list_rows(),
        };
        let banner =
            error_banner(&self.error).or_else(|| self.note.clone().map(|note| (note, Tone::Muted)));
        let footer = match (&self.confirm, &self.credentials, &self.options) {
            (Some(pending), _, _) => pending.footer(),
            (None, Some(editing), _) => editing.form.footer(),
            (None, None, Some(editing)) => editing.form.footer(),
            (None, None, None) => Vec::new(),
        };
        View {
            title: t("tui:sync.title"),
            tabs,
            banner,
            rows,
            cursor,
            empty: t(match self.tab {
                SyncTab::Platforms => "tui:sync.platforms.empty",
                SyncTab::Intake => "tui:sync.intake.empty",
                SyncTab::Sources => "tui:sync.sources.empty",
            }),
            footer,
            hints: self.hints(g.arrows_ud),
        }
    }

    /// 各行，以及光标所在的那一行。
    fn list_rows(&self) -> (Vec<Row>, Option<usize>) {
        let mut rows = Vec::new();
        let mut cursor = None;
        for (i, item) in self.items().iter().enumerate() {
            match item {
                Item::Platform(0) => rows.push(Row::heading(t("tui:sync.platforms"))),
                Item::Conflict(0) => {
                    let count = self.conflicts.len().to_string();
                    rows.push(Row::heading(tf("tui:sync.conflicts", &[("n", &count)])));
                }
                Item::Switch(_) if !rows.iter().any(|row| row.heading) => {
                    rows.push(Row::heading(t("tui:sync.intake.sources")));
                }
                _ => {}
            }
            if i == self.cursor {
                cursor = Some(rows.len());
            }
            rows.push(self.item_row(item));
        }
        (rows, cursor)
    }

    fn item_row(&self, item: &Item) -> Row {
        let settings = self.settings();
        match item {
            Item::Platform(i) => platform_row(&self.platforms[*i]),
            Item::Conflict(i) => {
                let conflict = &self.conflicts[*i];
                let left = format!("{}  {}", s(conflict, EXTERNAL_ID), s(conflict, DETAIL));
                let at = crate::clock::updated(&conflict[AT]);
                Row::item(left, at, Tone::Warning)
            }
            Item::Mode => {
                let mode = settings
                    .and_then(|map| map.get(f::MODE))
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let label = label_or_raw("tui:sync.intake.mode.", mode);
                Row::item(t("tui:sync.intake.mode"), label, Tone::Strong)
            }
            Item::Switch(key) => {
                let on = settings
                    .and_then(|map| map.get(key))
                    .and_then(|switch| switch[f::ENABLED].as_bool());
                Row::item(key.clone(), on_off(on == Some(true)), Tone::Strong)
            }
            Item::PollNow => Row::item(t("tui:sync.intake.pollNow"), "", Tone::Accent),
            Item::Source(i) => source_row(&self.sources[*i]),
        }
    }

    fn hints(&self, arrows: &str) -> Vec<(String, String)> {
        let pair = |k: &str, d: &str| (k.to_owned(), d.to_owned());
        if self.confirm.is_some() {
            return confirm_hints();
        }
        if self.credentials.is_some() {
            return form_hints();
        }
        if let Some(editing) = &self.options {
            if editing.types.is_some() {
                return picker_hints(arrows, "tui:sync.hint.pickType");
            }
            let mut out = form_hints();
            if editing.on_typed() {
                out.insert(1, pair("Tab", "tui:sync.hint.loadTypes"));
            }
            return out;
        }
        if self.picker.is_some() {
            return picker_hints(arrows, "tui:sync.hint.bind");
        }
        let mut out = vec![pair(arrows, "tui:common.keys.select")];
        if self.tabs.len() > 1 {
            out.push(pair("Tab", "tui:syncPanels.hint.tab"));
        }
        let keys: &[(&str, &str)] = match self.items().get(self.cursor) {
            Some(Item::Platform(_)) => &[
                ("Enter", "tui:sync.hint.credentials"),
                ("B", "tui:sync.hint.bind"),
                ("E", "tui:sync.hint.toggleBinding"),
                ("V", "tui:sync.hint.verify"),
                ("R", "tui:sync.hint.retry"),
                ("D", "tui:sync.hint.disconnect"),
            ],
            Some(Item::Conflict(_)) => &[("D", "tui:sync.hint.dismiss")],
            Some(Item::Mode) => &[("Enter", "tui:sync.hint.cycleMode")],
            Some(Item::Switch(_)) => &[
                ("Enter", "tui:syncPanels.hint.toggle"),
                ("V", "tui:sync.hint.check"),
            ],
            Some(Item::PollNow) => &[("Enter", "tui:sync.hint.pollNow")],
            Some(Item::Source(_)) => &[
                ("Enter", "tui:syncPanels.hint.toggle"),
                ("R", "tui:sync.hint.refresh"),
            ],
            None => &[],
        };
        out.extend(keys.iter().map(|(k, d)| pair(k, d)));
        // 宿主给了选项键的平台才有「编辑选项」（老宿主不给）。
        if let Some(Item::Platform(i)) = self.items().get(self.cursor) {
            if !option_keys(&self.platforms[*i]).is_empty() {
                out.push(pair("O", "tui:sync.hint.options"));
            }
        }
        out.extend(tail_hints());
        out
    }
}

/// 列表选择（绑定目标、工作项类型）：小标题加各项，光标跳过小标题。
fn picker_rows(title: &str, picker: &TargetPicker) -> (Vec<Row>, Option<usize>) {
    let mut rows = vec![Row::heading(tf(title, &[("platform", &picker.platform)]))];
    rows.extend(picker.items.iter().map(|item| {
        let label = match s(item, LABEL) {
            "" => s(item, f::TARGET),
            label => label,
        };
        Row::item(label, s(item, f::TARGET), Tone::Strong)
    }));
    (rows, Some(picker.cursor + 1))
}

fn picker_hints(arrows: &str, enter: &str) -> Vec<(String, String)> {
    vec![
        (arrows.to_owned(), "tui:common.keys.select".to_owned()),
        ("Enter".to_owned(), enter.to_owned()),
        ("Esc".to_owned(), "tui:common.keys.cancel".to_owned()),
    ]
}

/// 平台一行：名字；凭据存了几项、绑定到哪、出站积压、最近的错误。
fn platform_row(info: &Value) -> Row {
    let mut parts = Vec::new();
    let available = info[AVAILABLE].as_bool() != Some(false);
    if !available {
        parts.push(t("tui:sync.platform.unavailable"));
    }
    let need = names(&info[CREDENTIAL_FIELDS]);
    if !need.is_empty() {
        let stored = names(&info[STORED_FIELDS]).len().to_string();
        let total = need.len().to_string();
        parts.push(tf(
            "tui:sync.platform.credentials",
            &[("stored", &stored), ("total", &total)],
        ));
    }
    let binding = &info[BINDING];
    if binding.is_object() {
        parts.push(tf(
            "tui:sync.platform.bound",
            &[("target", s(binding, f::TARGET))],
        ));
        if binding[f::ENABLED].as_bool() != Some(true) {
            parts.push(t("tui:sync.platform.bindingOff"));
        }
    } else {
        parts.push(t("tui:sync.platform.unbound"));
    }
    for (field, key) in [
        (FAILED_OUTBOX, "tui:sync.platform.failed"),
        (PENDING_OUTBOX, "tui:sync.platform.pending"),
    ] {
        let count = n(&info[field]);
        if count > 0 {
            parts.push(tf(key, &[("n", &count.to_string())]));
        }
    }
    if let Some(code) = info[LAST_ERROR_CODE].as_str() {
        parts.push(tf("tui:sync.platform.lastError", &[("code", code)]));
    }
    let tone = if available {
        Tone::Strong
    } else {
        Tone::Subtle
    };
    Row::item(s(info, f::PLATFORM), parts.join(SEP), tone)
}

/// 外部来源一行：来源（对象种类）；开关、登录失效、连续失败、上次拉取。
fn source_row(source: &Value) -> Row {
    let left = format!("{} ({})", s(source, f::SOURCE), s(source, KIND));
    let mut parts = vec![on_off(source[f::ENABLED].as_bool() == Some(true))];
    let mut tone = Tone::Strong;
    if source[PAUSED_AUTH].as_bool() == Some(true) {
        parts.push(t("tui:sync.source.pausedAuth"));
        tone = Tone::Warning;
    }
    let failures = n(&source[PULL_FAILURES]);
    if failures > 0 {
        parts.push(tf(
            "tui:sync.source.failures",
            &[("n", &failures.to_string())],
        ));
    }
    let pulled = crate::clock::updated(&source[LAST_PULL_AT]);
    if !pulled.is_empty() {
        parts.push(tf("tui:sync.source.lastPull", &[("time", &pulled)]));
    }
    Row::item(left, parts.join(SEP), tone)
}
