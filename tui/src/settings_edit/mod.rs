//! `/settings <组>`：终端里能改的设置（方案 C N7–N12）。每组一个面板，借 `sync_panels` 的浮层、
//! 画法和按键框架（`SyncOverlay::Settings`），这里只管有哪些项、怎么显示、改了发什么。
//!
//! 一组 = 一个 [`Section`]：`get` 拉当前值，各项由组自己的文件（`runtime.rs`、`prompt_supplement.rs`、
//! `safety.rs`、`web_research.rs`、`subagent_ws.rs`、`models.rs`）从应答里摊成 [`Item`]；面板（[`panel`]）按 [`Edit`] 决定按键：
//! 开关 Enter 翻转，数字开输入框，几选一 Enter 轮换，长文字和多行列表交给外部编辑器。写一律部分更新、带 `base`；宿主说值过期（另一端刚改过）就用它给的当前值
//! 刷新，要确认（放宽安全）就出确认卡，确认后带 `confirm: true` 重发。
//!
//! 宿主列了 `settings.write.<组>` 才开；别处改了推 `settings_changed`，面板开着、没在输入就重拉。

mod models;
mod panel;
mod panel_view;
mod prompt_supplement;
mod runtime;
mod safety;
mod subagent_ws;
mod web_research;

pub use panel::SettingsPanel;

use serde_json::{Map, Value};

use crate::i18n::t;
use crate::protocol::host_info::{
    SETTINGS_WRITE_MODELS, SETTINGS_WRITE_PROMPT_SUPPLEMENT, SETTINGS_WRITE_RUNTIME,
    SETTINGS_WRITE_SAFETY, SETTINGS_WRITE_SUBAGENT_WS, SETTINGS_WRITE_WEB_RESEARCH,
};
use crate::protocol::settings_write::{self as m, fields, sections};
use crate::sync_panels::label_or_raw;

/// 可写的组，`/settings` 后面的参数就是 [`Section::name`]。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Section {
    Runtime,
    PromptSupplement,
    Safety,
    WebResearch,
    SubagentWs,
    Models,
}

impl Section {
    /// 全部组，列「终端里可以改」时按这个顺序。
    pub const ALL: [Section; 6] = [
        Section::Models,
        Section::Runtime,
        Section::PromptSupplement,
        Section::Safety,
        Section::WebResearch,
        Section::SubagentWs,
    ];

    /// 线上的组名（`settings_changed.section`、`/settings` 的参数）。
    pub fn name(self) -> &'static str {
        match self {
            Self::Runtime => sections::RUNTIME,
            Self::PromptSupplement => sections::PROMPT_SUPPLEMENT,
            Self::Safety => sections::SAFETY,
            Self::WebResearch => sections::WEB_RESEARCH,
            Self::SubagentWs => sections::SUBAGENT_WS,
            Self::Models => sections::MODELS,
        }
    }

    /// 宿主列了它才能改。
    pub fn capability(self) -> &'static str {
        match self {
            Self::Runtime => SETTINGS_WRITE_RUNTIME,
            Self::PromptSupplement => SETTINGS_WRITE_PROMPT_SUPPLEMENT,
            Self::Safety => SETTINGS_WRITE_SAFETY,
            Self::WebResearch => SETTINGS_WRITE_WEB_RESEARCH,
            Self::SubagentWs => SETTINGS_WRITE_SUBAGENT_WS,
            Self::Models => SETTINGS_WRITE_MODELS,
        }
    }

    /// `/settings` 的参数 → 组（大小写、连字符都认）。
    pub fn parse(arg: &str) -> Option<Self> {
        let wanted = arg.trim().to_ascii_lowercase().replace('-', "_");
        Self::ALL
            .into_iter()
            .find(|section| section.name() == wanted)
    }

    fn title(self) -> String {
        t(match self {
            Self::Runtime => "tui:settingsEdit.runtime.title",
            Self::PromptSupplement => "tui:settingsEdit.promptSupplement.title",
            Self::Safety => "tui:settingsEdit.safety.title",
            Self::WebResearch => "tui:settingsEdit.webResearch.title",
            Self::SubagentWs => "tui:settingsEdit.subagentWs.title",
            Self::Models => "tui:settingsEdit.models.title",
        })
    }

    fn get_method(self) -> &'static str {
        match self {
            Self::Runtime => m::RUNTIME_GET,
            Self::PromptSupplement => m::PROMPT_SUPPLEMENT_GET,
            Self::Safety => m::SAFETY_GET,
            Self::WebResearch => m::WEB_RESEARCH_GET,
            Self::SubagentWs => m::SUBAGENT_WS_GET,
            Self::Models => m::MODELS_GET,
        }
    }

    fn set_method(self) -> &'static str {
        match self {
            Self::Runtime => m::RUNTIME_SET,
            Self::PromptSupplement => m::PROMPT_SUPPLEMENT_SET,
            Self::Safety => m::SAFETY_SET,
            Self::WebResearch => m::WEB_RESEARCH_SET,
            Self::SubagentWs => m::SUBAGENT_WS_SET,
            Self::Models => m::MODELS_SET,
        }
    }

    /// `get` 的应答 → 各项（顺序就是显示顺序）；`in_thread` 是面板在某个对话里打开
    /// （安全设置多列本对话的访问范围）。
    fn items_in(self, data: &Value, in_thread: bool) -> Vec<Item> {
        match self {
            Self::Runtime => runtime::items(data),
            Self::PromptSupplement => prompt_supplement::items(data),
            Self::Safety => safety::items(data, in_thread),
            Self::WebResearch => web_research::items(data),
            Self::SubagentWs => subagent_ws::items(data),
            Self::Models => models::items(data),
        }
    }

    /// 改一项的写参数：模型组的槽位要包一层（见 [`models::params`]），其余同普通字段。
    fn write_params(self, item: &Item, value: Value) -> Value {
        match self {
            Self::Models => models::params(item, value),
            _ => field_params(item, value),
        }
    }

    /// 这一组的读写要带对话 id（安全设置的本对话访问范围）。
    fn per_thread(self) -> bool {
        self == Self::Safety
    }

    /// 字段名 → 显示名（确认卡里列改动用）；不认识的照原样。
    fn label(self, field: &str) -> String {
        let table: &[(&str, &str)] = match self {
            Self::Runtime => &runtime::LABELS,
            Self::PromptSupplement => &[],
            Self::Safety => &safety::LABELS,
            Self::WebResearch => &web_research::LABELS,
            Self::SubagentWs => &subagent_ws::LABELS,
            Self::Models => &models::LABELS,
        };
        table
            .iter()
            .find(|(name, _)| *name == field)
            .map_or_else(|| field.to_owned(), |(_, key)| t(key))
    }
}

/// 面板上的一项。
#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    /// 改哪一项：普通组是字段名，提示词补充是管线名。
    pub key: String,
    pub label: String,
    /// 宿主当前值（`base` 就带它）；没有为 `null`。
    pub value: Value,
    pub edit: Edit,
}

/// 这一项怎么改。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Edit {
    /// 开关：Enter / 空格翻转。
    Toggle,
    /// 非负整数：Enter 开输入框；`min`/`max` 是宿主报的范围（老宿主没报就不提示，交给宿主查）。
    Count { min: Option<u64>, max: Option<u64> },
    /// 同 [`Edit::Count`]，但输入框留空就是不限（发 `null`，`value` 为 `null` 时显示「不限」）。
    OptionalCount { min: Option<u64>, max: Option<u64> },
    /// 提示词补充：Enter 用外部编辑器改，空格启停，D 清空。`value` 是 `{content, enabled}` 或 `null`。
    Prompt,
    /// 几选一：Enter / 空格轮换到下一个取值。
    Choice(Vec<String>),
    /// 列表字段里的一个成员（参数是列表字段名）：Enter / 空格把 [`Item::key`] 加进或移出列表，
    /// `value` 是它现在在不在列表里。
    Member(&'static str),
    /// 字符串列表：Enter 用外部编辑器改，一行一条；参数是行右边「几条」的语言键（带 `count`）。
    Lines(&'static str),
}

/// 普通字段的写参数：`{<字段>: 新值, base: {<字段>: 旧值}}`。
fn field_params(item: &Item, value: Value) -> Value {
    let mut base = Map::new();
    base.insert(item.key.clone(), item.value.clone());
    let mut params = Map::new();
    params.insert(item.key.clone(), value);
    params.insert(fields::BASE.to_owned(), Value::Object(base));
    Value::Object(params)
}

/// 枚举值显示名的语言键前缀（认不出的照原样显示）。
const VALUE_PREFIX: &str = "tui:settingsEdit.value.";

/// 值的显示：开关写开 / 关，数字原样，枚举查显示名，没有写「未设置」。
fn shown(value: &Value) -> String {
    match value {
        Value::Bool(true) => t("tui:settingsEdit.value.on"),
        Value::Bool(false) => t("tui:settingsEdit.value.off"),
        Value::Null => t("tui:settingsEdit.value.unset"),
        Value::String(text) => label_or_raw(VALUE_PREFIX, text),
        other => other.to_string(),
    }
}

#[cfg(test)]
#[path = "settings_edit_tests.rs"]
mod tests;
