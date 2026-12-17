//! `/sync` 平台行的「编辑选项」（O）：照图形版绑定表单，逐个选项键输入（不遮蔽），初值取已有绑定；
//! 工作项类型那一步按 Tab 调 `issue_sync.work_item_types` 列出来选，列不出来照样手填。
//!
//! 选项键、哪个键是工作项类型、凭证类型选项都由宿主在平台条目上给（`option_keys` /
//! `typed_option` / `token_options`），这里不写死平台和键；老宿主不给 `option_keys` 就没有这个动作。
//! 保存时目标和启用状态照旧，选项是表单里的各键再并上 `token_options`（同图形版 `withTokenOption`）。

use crossterm::event::KeyCode;
use serde_json::{json, Map, Value};

use super::form::{Form, FormStep};
use super::sync_panel::{SyncPanel, TargetPicker};
use super::sync_platforms::{binding_save, names, BINDING};
use super::{items_of, label_or_raw, s, step, Action, Request, Then};
use crate::i18n::t;
use crate::protocol::sync::{self as m, fields as f};

/// 没有专门文案的选项键：按这个前缀找语言键，没有就照原样显示键名。
const OPTION_LABEL_PREFIX: &str = "tui:sync.option.";

/// 正在编辑某个平台的绑定选项。
pub struct OptionsForm {
    pub form: Form,
    pub platform: String,
    pub keys: Vec<String>,
    /// 工作项类型是第几步（`keys` 下标）；平台没有就 `None`。
    pub typed: Option<usize>,
    /// 读到的绑定（目标、启用、基准版本、原选项）。
    pub binding: Value,
    /// 宿主给的凭证类型选项：列类型时带上，保存时并进去。
    pub token_options: Map<String, Value>,
    /// 列出来的工作项类型（开着时上下选、Enter 填回）。
    pub types: Option<TargetPicker>,
}

impl OptionsForm {
    /// 现在停在工作项类型那一步。
    pub fn on_typed(&self) -> bool {
        self.typed == Some(self.form.index)
    }
}

/// 宿主给的选项键；老宿主没有这个字段、或平台不用填选项时为空（不给编辑选项）。
pub fn option_keys(info: &Value) -> Vec<String> {
    names(&info[f::OPTION_KEYS])
}

impl SyncPanel {
    /// O：没有绑定先说要选目标；否则按选项键开表单，初值取已有绑定的选项。
    pub(super) fn open_options(&mut self, i: usize) -> Action {
        let info = &self.platforms[i];
        let keys = option_keys(info);
        let binding = info[BINDING].clone();
        if keys.is_empty() {
            return Action::Stay;
        }
        if !binding.is_object() {
            self.note = Some(t("tui:sync.options.needTarget"));
            return Action::Stay;
        }
        let typed_key = s(info, f::TYPED_OPTION);
        let typed = keys.iter().position(|key| key == typed_key);
        let labels = keys
            .iter()
            .enumerate()
            .map(|(at, key)| {
                if typed == Some(at) {
                    t("tui:sync.options.typed")
                } else {
                    label_or_raw(OPTION_LABEL_PREFIX, key)
                }
            })
            .collect();
        let mut form = Form::new(labels, false);
        for (value, key) in form.values.iter_mut().zip(&keys) {
            *value = s(&binding[f::OPTIONS], key).to_owned();
        }
        self.options = Some(OptionsForm {
            form,
            platform: s(info, f::PLATFORM).to_owned(),
            keys,
            typed,
            binding,
            token_options: info[f::TOKEN_OPTIONS]
                .as_object()
                .cloned()
                .unwrap_or_default(),
            types: None,
        });
        Action::Stay
    }

    /// 选项表单开着时的按键：类型列表开着先归列表，Tab 在类型那一步去列类型。
    pub(super) fn options_key(&mut self, code: KeyCode) -> Action {
        let Some(editing) = self.options.as_mut() else {
            return Action::Stay;
        };
        if let Some(picker) = editing.types.as_mut() {
            match code {
                KeyCode::Esc => editing.types = None,
                KeyCode::Up | KeyCode::Down => {
                    picker.cursor = step(picker.cursor, picker.items.len(), code);
                }
                KeyCode::Enter => {
                    let picked = picker
                        .items
                        .get(picker.cursor)
                        .map(|item| s(item, f::TARGET));
                    if let (Some(picked), Some(at)) = (picked, editing.typed) {
                        editing.form.values[at] = picked.to_owned();
                    }
                    editing.types = None;
                }
                _ => {}
            }
            return Action::Stay;
        }
        if code == KeyCode::Tab && editing.on_typed() {
            return self.load_types();
        }
        match editing.form.key(code) {
            FormStep::Stay => Action::Stay,
            FormStep::Cancel => {
                self.options = None;
                Action::Stay
            }
            FormStep::Done(values) => self.save_options(values),
        }
    }

    /// 列工作项类型：按绑定的目标、带凭证类型选项。目标为空时只提示（照样可以手填）。
    fn load_types(&mut self) -> Action {
        let Some(editing) = self.options.as_ref() else {
            return Action::Stay;
        };
        let target = s(&editing.binding, f::TARGET);
        if target.trim().is_empty() {
            self.note = Some(t("tui:sync.options.needTarget"));
            return Action::Stay;
        }
        Action::Call(Request {
            method: m::ISSUE_SYNC_WORK_ITEM_TYPES,
            params: json!({
                f::PLATFORM: editing.platform,
                f::TARGET: target,
                f::OPTIONS: editing.token_options,
            }),
            done: "tui:sync.options.typesPick",
            then: Then::Types,
        })
    }

    /// 交出选项：表单里的各键并上凭证类型选项，目标、启用状态、基准版本照旧。
    fn save_options(&mut self, values: Vec<String>) -> Action {
        let Some(editing) = self.options.take() else {
            return Action::Stay;
        };
        let mut options: Map<String, Value> = editing
            .keys
            .into_iter()
            .zip(values.into_iter().map(Value::from))
            .collect();
        options.extend(editing.token_options);
        let mut binding = editing.binding;
        binding[f::OPTIONS] = Value::Object(options);
        let target = s(&binding, f::TARGET).to_owned();
        let enabled = binding[f::ENABLED].as_bool().unwrap_or(false);
        Action::Call(binding_save(&editing.platform, &binding, target, enabled))
    }

    /// 拿到工作项类型：空的提示「没有可选的，直接输入」，否则打开列表。表单已关就不管。
    pub(super) fn accept_types(&mut self, result: &Value) -> Option<String> {
        let editing = self.options.as_mut()?;
        let items = items_of(result);
        if items.is_empty() {
            return Some(t("tui:sync.options.typesEmpty"));
        }
        editing.types = Some(TargetPicker {
            platform: editing.platform.clone(),
            items,
            cursor: 0,
        });
        None
    }
}
