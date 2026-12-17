//! 一组设置的面板：状态与按键（拼 [`crate::sync_panels::View`] 在 `panel_view.rs`，由 `sync_panels_view` 画）。调宿主、起编辑器由
//! `sync_panels/app.rs` 做，结果经 [`SettingsPanel::accept`] / [`SettingsPanel::refuse`] /
//! [`SettingsPanel::edited`] 交回。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::prompt_supplement::{self, current, EXTENSION};
use super::{safety, shown, subagent_ws, Edit, Item, Section};
use crate::i18n::{t, tf};
use crate::msg::RemoteError;
use crate::protocol::settings_write::{codes, fields};
use crate::protocol::threads_manage::codes::CONFIRM_REQUIRED;
use crate::sync_panels::form::{Form, FormStep, Pending, PendingStep};
use crate::sync_panels::{step, Action, Load, Request, Slot, TextEdit, Then};
use crate::theme::Tone;

/// 写成功的提示。
const SAVED: &str = "tui:settingsEdit.saved";

/// 等用户确认的一次写：确认卡上的几行字，确认后原样发的参数。
pub struct Confirm {
    pub lines: Vec<String>,
    pub params: Value,
}

pub struct SettingsPanel {
    pub section: Section,
    /// 最近一次 `get` / `set` 的应答（宿主说过期时换成它给的当前值）。
    pub data: Value,
    pub cursor: usize,
    /// 正在输入数字（改光标所在的那一项）。
    pub form: Option<Form>,
    pub confirm: Option<Confirm>,
    /// 列表上方的一行：出错、过期、别处改过。
    pub banner: Option<(String, Tone)>,
    /// 上一次发出的写参数：宿主要确认时加上 `confirm: true` 重发。
    sent: Option<Value>,
    /// 正在用外部编辑器改的那一项。
    editing: Option<Item>,
    /// 在哪个对话里打开的（只有要带对话 id 的组才用，见 [`Section::per_thread`]）。
    thread_id: Option<String>,
}

impl SettingsPanel {
    pub fn new(section: Section) -> Self {
        Self {
            section,
            data: Value::Null,
            cursor: 0,
            form: None,
            confirm: None,
            banner: None,
            sent: None,
            editing: None,
            thread_id: None,
        }
    }

    /// 在对话里打开：要带对话 id 的组（安全设置）多列本对话那一项，其余组忽略它。
    pub fn with_thread(mut self, thread_id: Option<String>) -> Self {
        self.thread_id = thread_id.filter(|_| self.section.per_thread());
        self
    }

    pub fn items(&self) -> Vec<Item> {
        self.section.items_in(&self.data, self.thread_id.is_some())
    }

    /// 要拉的数据（顺手清掉上次的说明）。
    pub fn loads(&mut self) -> Vec<Load> {
        self.banner = None;
        vec![Load {
            method: self.section.get_method(),
            params: self.with_thread_id(json!({})),
            slot: Slot::Settings,
        }]
    }

    /// 带上对话 id（有的话）。
    fn with_thread_id(&self, mut params: Value) -> Value {
        if let Some(id) = &self.thread_id {
            params[fields::THREAD_ID] = Value::from(id.as_str());
        }
        params
    }

    pub fn fill(&mut self, result: Result<Value, String>) {
        match result {
            Ok(value) => self.data = value,
            Err(error) => self.banner = Some((error, Tone::Danger)),
        }
        self.clamp();
    }

    /// 写成功：应答就是写后的整组值。
    pub fn accept(&mut self, result: &Value) {
        self.data = result.clone();
        self.clamp();
    }

    /// 写失败：过期就换成宿主的当前值，要确认就出确认卡，别的写在列表上方。
    pub fn refuse(&mut self, error: &RemoteError) {
        let current = &error.extra[fields::CURRENT];
        if error.code == codes::STALE && current.is_object() {
            self.data = current.clone();
            self.clamp();
            self.banner = Some((error.to_string(), Tone::Warning));
            return;
        }
        if error.code == CONFIRM_REQUIRED {
            if let Some(mut params) = self.sent.take() {
                params[fields::CONFIRM] = Value::Bool(true);
                let lines = self.confirm_lines(&error.extra[fields::CHANGES]);
                self.confirm = Some(Confirm { lines, params });
                return;
            }
        }
        self.banner = Some((error.to_string(), Tone::Danger));
    }

    /// 外部编辑器回来了：`Some` 是改过的内容，`None` 是没改或出错。提示词补充去掉首尾空白（空的就是
    /// 删掉），列表按行拆成数组。
    pub fn edited(&mut self, text: Option<String>) -> Action {
        let Some(item) = self.editing.take() else {
            return Action::Stay;
        };
        let Some(text) = text else {
            return Action::Stay;
        };
        let params = if matches!(item.edit, Edit::Lines(_)) {
            subagent_ws::params(&item, &text)
        } else {
            let (_, enabled) = current(&item);
            prompt_supplement::params(&item, text.trim(), enabled)
        };
        self.call(params)
    }

    /// 别处改了这一组：空闲时要重拉（回 `true`）；正在输入或确认时不打断，只提示一句。
    pub fn settings_changed(&mut self, section: &str) -> bool {
        if section != self.section.name() {
            return false;
        }
        if self.form.is_some() || self.confirm.is_some() || self.editing.is_some() {
            self.banner = Some((t("tui:settingsEdit.changedElsewhere"), Tone::Muted));
            return false;
        }
        true
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        if self.confirm.is_some() {
            return match Pending::key(code) {
                PendingStep::Confirm => self
                    .confirm
                    .take()
                    .map_or(Action::Stay, |confirm| self.call(confirm.params)),
                PendingStep::Cancel => {
                    self.confirm = None;
                    Action::Stay
                }
                PendingStep::Stay => Action::Stay,
            };
        }
        if let Some(form) = self.form.as_mut() {
            let next = form.key(code);
            return match next {
                FormStep::Stay => Action::Stay,
                FormStep::Cancel => {
                    self.form = None;
                    Action::Stay
                }
                FormStep::Done(values) => {
                    self.form = None;
                    self.submit_count(values)
                }
            };
        }
        match code {
            KeyCode::Esc | KeyCode::Char('q') => return Action::Close,
            KeyCode::F(5) => return Action::Reload,
            KeyCode::Up | KeyCode::Down => {
                self.cursor = step(self.cursor, self.items().len(), code);
                return Action::Stay;
            }
            _ => {}
        }
        match self.items().into_iter().nth(self.cursor) {
            Some(item) => self.item_key(item, code),
            None => Action::Stay,
        }
    }

    fn item_key(&mut self, item: Item, code: KeyCode) -> Action {
        let written = !item.value.is_null();
        match (item.edit.clone(), code) {
            (Edit::Toggle, KeyCode::Enter | KeyCode::Char(' ')) => {
                let next = !item.value.as_bool().unwrap_or_default();
                self.call(self.section.write_params(&item, Value::Bool(next)))
            }
            (Edit::Count { min, max }, KeyCode::Enter) => {
                let label = count_label(&item, min, max, false);
                let initial = item.value.as_u64().map(|n| n.to_string());
                self.form = Some(Form::single(label, initial.as_deref().unwrap_or_default()));
                Action::Stay
            }
            (Edit::OptionalCount { min, max }, KeyCode::Enter) => {
                let label = count_label(&item, min, max, true);
                let initial = item.value.as_u64().map(|n| n.to_string());
                self.form = Some(Form::single(label, initial.as_deref().unwrap_or_default()));
                Action::Stay
            }
            (Edit::Choice(options), KeyCode::Enter | KeyCode::Char(' ')) => {
                let next = safety::next_choice(&options, &item.value);
                self.call(self.section.write_params(&item, next))
            }
            (Edit::Member(list), KeyCode::Enter | KeyCode::Char(' ')) => {
                let params = safety::member_params(&self.data, &item, list);
                self.call(params)
            }
            (Edit::Lines(_), KeyCode::Enter) => {
                let initial = subagent_ws::initial(&item);
                self.editing = Some(item);
                Action::Edit(TextEdit {
                    initial,
                    extension: subagent_ws::EXTENSION,
                })
            }
            (Edit::Prompt, KeyCode::Enter) => {
                let (initial, _) = current(&item);
                self.editing = Some(item);
                Action::Edit(TextEdit {
                    initial,
                    extension: EXTENSION,
                })
            }
            (Edit::Prompt, KeyCode::Char(' ')) if written => {
                let (content, enabled) = current(&item);
                self.call(prompt_supplement::params(&item, &content, !enabled))
            }
            (Edit::Prompt, KeyCode::Char('d') | KeyCode::Delete) if written => {
                let text = tf(
                    "tui:settingsEdit.promptSupplement.confirmClear",
                    &[("name", &item.label)],
                );
                self.confirm = Some(Confirm {
                    lines: vec![text],
                    params: prompt_supplement::params(&item, "", true),
                });
                Action::Stay
            }
            _ => Action::Stay,
        }
    }

    /// 数字输入框提交了：留空只对「留空为不限」的项有效（发 `null`）。
    fn submit_count(&mut self, values: Vec<String>) -> Action {
        let text = values.into_iter().next().unwrap_or_default();
        let Some(item) = self.items().into_iter().nth(self.cursor) else {
            return Action::Stay;
        };
        let optional = matches!(item.edit, Edit::OptionalCount { .. });
        let value = match text.trim() {
            "" if optional => Value::Null,
            trimmed => match trimmed.parse::<u64>() {
                Ok(number) => Value::from(number),
                Err(_) => {
                    self.banner = Some((t("tui:settingsEdit.notANumber"), Tone::Danger));
                    return Action::Stay;
                }
            },
        };
        self.call(self.section.write_params(&item, value))
    }

    fn call(&mut self, params: Value) -> Action {
        self.banner = None;
        let params = self.with_thread_id(params);
        self.sent = Some(params.clone());
        Action::Call(Request {
            method: self.section.set_method(),
            params,
            done: SAVED,
            then: Then::Apply,
        })
    }

    fn clamp(&mut self) {
        self.cursor = self.cursor.min(self.items().len().saturating_sub(1));
    }

    /// 确认卡：先一句「会放宽安全限制」，再每项改动一行「名字：旧 → 新」。
    fn confirm_lines(&self, changes: &Value) -> Vec<String> {
        let mut lines = vec![t("tui:settingsEdit.confirm.loosen")];
        for change in changes.as_array().into_iter().flatten() {
            let field = change[fields::FIELD].as_str().unwrap_or_default();
            lines.push(tf(
                "tui:settingsEdit.confirm.change",
                &[
                    ("field", &self.section.label(field)),
                    ("from", &shown(&change[fields::FROM])),
                    ("to", &shown(&change[fields::TO])),
                ],
            ));
        }
        lines
    }
}

/// 数字输入框的标签：宿主报了范围就带上；`optional` 时提一句留空为不限。
fn count_label(item: &Item, min: Option<u64>, max: Option<u64>, optional: bool) -> String {
    let key = if optional {
        "tui:settingsEdit.withRangeOrEmpty"
    } else {
        "tui:settingsEdit.withRange"
    };
    match (min, max) {
        (Some(min), Some(max)) => tf(
            key,
            &[
                ("name", &item.label),
                ("min", &min.to_string()),
                ("max", &max.to_string()),
            ],
        ),
        _ if optional => tf("tui:settingsEdit.orEmpty", &[("name", &item.label)]),
        _ => item.label.clone(),
    }
}
