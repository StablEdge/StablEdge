//! `/sync` 面板的状态和按键：任务同步（平台、凭据、绑定、冲突、重试、断开，见
//! [`super::sync_platforms`]）、接单设置（模式、各来源开关、立即拉取、校验）、外部来源（开关、
//! 刷新）。画面在 [`super::sync_rows`]。
//!
//! 接单设置只能整份保存：改哪一项都是拿 `intake.settings.get` 的整份改一个字段再存回去。
//! 「有哪些来源开关」不写死：设置里凡是带 `enabled` 布尔的子对象都算一个（退役的除外）。

use crossterm::event::KeyCode;
use serde_json::{json, Map, Value};

use super::form::{Form, FormStep, Pending, PendingStep};
use super::sync_options::OptionsForm;
use super::{items_of, s, step, Action, Load, Request, Slot, Then};
use crate::protocol::sync::{self as m, fields as f};

/// 接单模式的轮换顺序（同图形版）。
pub const INTAKE_MODES: [&str; 3] = ["off", "observe", "auto"];
/// 设置里已经退役、不再生效的开关（保存时宿主恒写关）。
const RETIRED_SWITCHES: [&str; 1] = ["team"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SyncTab {
    Platforms,
    Intake,
    Sources,
}

/// 当前页签里可选的一项。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Item {
    Platform(usize),
    Conflict(usize),
    Mode,
    Switch(String),
    PollNow,
    Source(usize),
}

/// 正在给某个平台填凭据。
pub struct CredentialForm {
    pub form: Form,
    pub platform: String,
    pub fields: Vec<String>,
}

/// 正在给某个平台选绑定目标。
pub struct TargetPicker {
    pub platform: String,
    pub items: Vec<Value>,
    pub cursor: usize,
}

pub struct SyncPanel {
    pub tabs: Vec<SyncTab>,
    pub tab: SyncTab,
    pub cursor: usize,
    pub platforms: Vec<Value>,
    pub conflicts: Vec<Value>,
    /// `intake.settings.get` 的整份应答（`{settings, ...}`）。
    pub intake: Option<Value>,
    pub sources: Vec<Value>,
    pub error: Option<String>,
    /// 一句说明（例如这个平台不用填凭据），按下一个键就收起。
    pub note: Option<String>,
    pub confirm: Option<Pending>,
    pub credentials: Option<CredentialForm>,
    pub picker: Option<TargetPicker>,
    /// 正在编辑绑定选项（[`super::sync_options`]）。
    pub options: Option<OptionsForm>,
}

impl SyncPanel {
    /// 宿主两样都不支持时 `None`。
    pub fn new(issue_sync: bool, intake: bool) -> Option<Self> {
        let mut tabs = Vec::new();
        if issue_sync {
            tabs.push(SyncTab::Platforms);
        }
        if intake {
            tabs.extend([SyncTab::Intake, SyncTab::Sources]);
        }
        let tab = *tabs.first()?;
        Some(Self {
            tabs,
            tab,
            cursor: 0,
            platforms: Vec::new(),
            conflicts: Vec::new(),
            intake: None,
            sources: Vec::new(),
            error: None,
            note: None,
            confirm: None,
            credentials: None,
            picker: None,
            options: None,
        })
    }

    /// 只拉当前页签的数据（切页签时再拉别的）。
    pub fn loads(&mut self) -> Vec<Load> {
        self.error = None;
        let load = |method, slot| Load {
            method,
            params: json!({}),
            slot,
        };
        match self.tab {
            SyncTab::Platforms => vec![
                load(m::ISSUE_SYNC_PLATFORMS, Slot::Platforms),
                load(m::ISSUE_SYNC_CONFLICTS, Slot::Conflicts),
            ],
            SyncTab::Intake => vec![load(m::INTAKE_SETTINGS_GET, Slot::Intake)],
            SyncTab::Sources => vec![load(m::EXT_SOURCE_STATUS, Slot::Sources)],
        }
    }

    pub fn fill(&mut self, slot: Slot, result: Result<Value, String>) {
        let value = match result {
            Ok(value) => value,
            Err(error) => return self.error = Some(error),
        };
        match slot {
            Slot::Platforms => self.platforms = items_of(&value),
            Slot::Conflicts => self.conflicts = items_of(&value),
            Slot::Intake => self.intake = Some(value),
            Slot::Sources => self.sources = items_of(&value),
            _ => {}
        }
        self.cursor = self.cursor.min(self.items().len().saturating_sub(1));
    }

    pub fn settings(&self) -> Option<&Map<String, Value>> {
        self.intake.as_ref()?[f::SETTINGS].as_object()
    }

    /// 来源开关的键名（设置里带 `enabled` 布尔的子对象，按键名排序）。
    pub fn switches(&self) -> Vec<String> {
        let Some(settings) = self.settings() else {
            return Vec::new();
        };
        settings
            .iter()
            .filter(|(key, value)| {
                value[f::ENABLED].is_boolean() && !RETIRED_SWITCHES.contains(&key.as_str())
            })
            .map(|(key, _)| key.clone())
            .collect()
    }

    pub fn items(&self) -> Vec<Item> {
        match self.tab {
            SyncTab::Platforms => (0..self.platforms.len())
                .map(Item::Platform)
                .chain((0..self.conflicts.len()).map(Item::Conflict))
                .collect(),
            SyncTab::Intake if self.intake.is_none() => Vec::new(),
            SyncTab::Intake => std::iter::once(Item::Mode)
                .chain(self.switches().into_iter().map(Item::Switch))
                .chain(std::iter::once(Item::PollNow))
                .collect(),
            SyncTab::Sources => (0..self.sources.len()).map(Item::Source).collect(),
        }
    }

    /// 确认、凭据输入、选项编辑、目标选择开着时按键先归它们。
    pub fn key(&mut self, code: KeyCode) -> Action {
        self.note = None;
        if self.confirm.is_some() {
            match Pending::key(code) {
                PendingStep::Confirm => {
                    return self
                        .confirm
                        .take()
                        .map_or(Action::Stay, |p| Action::Call(p.request))
                }
                PendingStep::Cancel => self.confirm = None,
                PendingStep::Stay => {}
            }
            return Action::Stay;
        }
        if let Some(editing) = self.credentials.as_mut() {
            return match editing.form.key(code) {
                FormStep::Stay => Action::Stay,
                FormStep::Cancel => {
                    self.credentials = None;
                    Action::Stay
                }
                FormStep::Done(values) => self.save_credentials(values),
            };
        }
        if self.options.is_some() {
            return self.options_key(code);
        }
        if self.picker.is_some() {
            return self.picker_key(code);
        }
        match code {
            KeyCode::Esc | KeyCode::Char('q') => Action::Close,
            KeyCode::Tab | KeyCode::Right => self.switch_tab(1),
            KeyCode::BackTab | KeyCode::Left => self.switch_tab(self.tabs.len() - 1),
            KeyCode::F(5) => Action::Reload,
            KeyCode::Up | KeyCode::Down => {
                self.cursor = step(self.cursor, self.items().len(), code);
                Action::Stay
            }
            _ => match self.items().get(self.cursor).cloned() {
                Some(item) => self.item_key(item, code),
                None => Action::Stay,
            },
        }
    }

    fn switch_tab(&mut self, by: usize) -> Action {
        let at = self
            .tabs
            .iter()
            .position(|tab| *tab == self.tab)
            .unwrap_or(0);
        let next = self.tabs[(at + by) % self.tabs.len()];
        if next == self.tab {
            return Action::Stay;
        }
        self.tab = next;
        self.cursor = 0;
        Action::Reload
    }

    fn item_key(&mut self, item: Item, code: KeyCode) -> Action {
        let toggle = matches!(code, KeyCode::Enter | KeyCode::Char(' '));
        match (item, code) {
            (Item::Platform(i), _) => self.platform_key(i, code),
            (Item::Conflict(i), KeyCode::Enter | KeyCode::Delete | KeyCode::Char('d')) => {
                let params = json!({ f::ID: s(&self.conflicts[i], f::ID) });
                call(
                    m::ISSUE_SYNC_CONFLICT_DISMISS,
                    params,
                    "tui:sync.conflict.dismissed",
                )
            }
            (Item::Mode, _) if toggle => self.save_intake(|settings| {
                let now = settings[f::MODE].as_str().unwrap_or_default();
                let at = INTAKE_MODES.iter().position(|mode| *mode == now);
                let next = at.map_or(0, |i| (i + 1) % INTAKE_MODES.len());
                settings[f::MODE] = Value::from(INTAKE_MODES[next]);
            }),
            (Item::Switch(key), _) if toggle => self.save_intake(move |settings| {
                let on = settings[&key][f::ENABLED].as_bool().unwrap_or(false);
                settings[&key][f::ENABLED] = Value::Bool(!on);
            }),
            (Item::Switch(key), KeyCode::Char('v')) => Action::Call(Request {
                method: m::INTAKE_CHECK,
                params: json!({ f::SOURCE: key }),
                done: "tui:sync.verify.ok",
                then: Then::Check,
            }),
            (Item::PollNow, KeyCode::Enter) => {
                call(m::INTAKE_POLL_NOW, json!({}), "tui:sync.intake.polled")
            }
            (Item::Source(i), _) if toggle => {
                let source = &self.sources[i];
                let enabled = !source[f::ENABLED].as_bool().unwrap_or(false);
                let params = json!({ f::SOURCE: s(source, f::SOURCE), f::ENABLED: enabled });
                call(m::EXT_SOURCE_SET_ENABLED, params, "tui:sync.source.saved")
            }
            (Item::Source(i), KeyCode::Char('r')) => {
                let params = json!({ f::SOURCE: s(&self.sources[i], f::SOURCE) });
                call(m::EXT_SOURCE_REFRESH, params, "tui:sync.source.refreshed")
            }
            _ => Action::Stay,
        }
    }

    /// 改整份接单设置里的一处再存回去。
    fn save_intake(&self, change: impl FnOnce(&mut Value)) -> Action {
        let Some(mut settings) = self.intake.as_ref().map(|view| view[f::SETTINGS].clone()) else {
            return Action::Stay;
        };
        change(&mut settings);
        call(m::INTAKE_SETTINGS_SAVE, settings, "tui:sync.intake.saved")
    }
}

/// 一次普通写操作：成功提示 `done`，重拉。
pub(super) fn call(method: &'static str, params: Value, done: &'static str) -> Action {
    Action::Call(Request {
        method,
        params,
        done,
        then: Then::Reload,
    })
}
