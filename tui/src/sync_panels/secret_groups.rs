//! `/secret-groups` 面板：密钥变量按组列出（只有名字、说明、是否已存值，不带值），
//! 组可以改名、解散（先确认），变量可以勾选后移到别的组（输入组名，没有就新建，留空移到未分组）。
//! 只改组表，不碰变量值。

use std::collections::BTreeSet;

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::form::{confirm_hints, error_banner, form_hints, item_row, tail_hints};
use super::form::{Form, FormStep, Pending, PendingStep};
use super::sync_panel::call;
use super::sync_rows::SEP;
use super::{items_of, s, step, Action, Load, Request, Row, Slot, Then, View};
use crate::i18n::{t, tf};
use crate::protocol::sync::{self as m, fields as f};
use crate::theme::{Glyphs, Tone};

/// 条目里的字段。
const DESCRIPTION: &str = "description";
const AVAILABLE: &str = "available";
/// 变量行比组行多缩进一级。
const INDENT: &str = "  ";

/// 可选的一项。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GroupItem {
    Group { id: String, name: String },
    Entry(usize),
}

/// 正在输入什么。
pub enum Edit {
    Rename { group_id: String },
    Move { names: Vec<String> },
}

pub struct SecretGroupsPanel {
    pub entries: Vec<Value>,
    pub cursor: usize,
    /// 勾选了要一起移动的变量名。
    pub marked: BTreeSet<String>,
    pub form: Option<(Form, Edit)>,
    pub confirm: Option<Pending>,
    pub error: Option<String>,
}

pub fn loads() -> Vec<Load> {
    vec![Load {
        method: m::SECRET_GROUP_LIST,
        params: json!({}),
        slot: Slot::Secrets,
    }]
}

impl SecretGroupsPanel {
    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
            cursor: 0,
            marked: BTreeSet::new(),
            form: None,
            confirm: None,
            error: None,
        }
    }

    pub fn fill(&mut self, result: Result<Value, String>) {
        match result {
            Ok(value) => {
                self.error = None;
                self.entries = items_of(&value);
                let names: BTreeSet<&str> = self.entries.iter().map(|e| s(e, f::NAME)).collect();
                self.marked.retain(|name| names.contains(name.as_str()));
            }
            Err(error) => self.error = Some(error),
        }
        self.cursor = self.cursor.min(self.items().len().saturating_sub(1));
    }

    /// 组按名字排，每组后面跟它的变量；未分组的变量排最后。
    pub fn items(&self) -> Vec<GroupItem> {
        let mut groups: Vec<(String, String)> = self
            .entries
            .iter()
            .filter_map(|e| {
                Some((
                    s(e, f::GROUP).to_owned(),
                    e[f::GROUP_ID].as_str()?.to_owned(),
                ))
            })
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        groups.dedup_by(|a, b| a.1 == b.1);
        let mut out = Vec::new();
        for (name, id) in groups {
            let members = self.members(Some(&id));
            out.push(GroupItem::Group { id, name });
            out.extend(members.into_iter().map(GroupItem::Entry));
        }
        out.extend(self.members(None).into_iter().map(GroupItem::Entry));
        out
    }

    fn members(&self, group_id: Option<&str>) -> Vec<usize> {
        (0..self.entries.len())
            .filter(|i| self.entries[*i][f::GROUP_ID].as_str() == group_id)
            .collect()
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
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
        if let Some((form, _)) = self.form.as_mut() {
            return match form.key(code) {
                FormStep::Stay => Action::Stay,
                FormStep::Cancel => {
                    self.form = None;
                    Action::Stay
                }
                FormStep::Done(values) => self.submit(values),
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
        match (self.items().get(self.cursor).cloned(), code) {
            (Some(GroupItem::Entry(i)), KeyCode::Char(' ')) => {
                let name = s(&self.entries[i], f::NAME).to_owned();
                if !self.marked.remove(&name) {
                    self.marked.insert(name);
                }
            }
            (Some(GroupItem::Entry(i)), KeyCode::Char('m')) => {
                let names: Vec<String> = if self.marked.is_empty() {
                    vec![s(&self.entries[i], f::NAME).to_owned()]
                } else {
                    self.marked.iter().cloned().collect()
                };
                let label = t("tui:secret.group.moveTo");
                self.form = Some((Form::single(label, ""), Edit::Move { names }));
            }
            (Some(GroupItem::Group { id, name }), KeyCode::Char('r') | KeyCode::Enter) => {
                let label = t("tui:secret.group.newName");
                let form = Form::single(label, &name);
                self.form = Some((form, Edit::Rename { group_id: id }));
            }
            (Some(GroupItem::Group { id, name }), KeyCode::Char('d') | KeyCode::Delete) => {
                self.confirm = Some(Pending {
                    text: tf("tui:secret.group.confirmDissolve", &[("name", &name)]),
                    request: Request {
                        method: m::SECRET_GROUP_DISSOLVE,
                        params: json!({ f::GROUP_ID: id, f::CONFIRM: true }),
                        done: "tui:secret.group.dissolved",
                        then: Then::Reload,
                    },
                });
            }
            _ => {}
        }
        Action::Stay
    }

    fn submit(&mut self, values: Vec<String>) -> Action {
        let Some((_, edit)) = self.form.take() else {
            return Action::Stay;
        };
        let value = values.into_iter().next().unwrap_or_default();
        let value = value.trim();
        match edit {
            Edit::Rename { .. } if value.is_empty() => Action::Stay,
            Edit::Rename { group_id } => call(
                m::SECRET_GROUP_RENAME,
                json!({ f::GROUP_ID: group_id, f::NAME: value }),
                "tui:secret.group.renamed",
            ),
            Edit::Move { names } => {
                self.marked.clear();
                let mut params = json!({ f::NAMES: names });
                if !value.is_empty() {
                    params[f::GROUP] = Value::from(value);
                }
                call(m::SECRET_GROUP_MOVE, params, "tui:secret.group.moved")
            }
        }
    }

    pub fn view(&self, g: &Glyphs) -> View {
        let mut rows = Vec::new();
        let mut ungrouped = false;
        for item in self.items() {
            match item {
                GroupItem::Group { name, id } => {
                    let count = self.members(Some(&id)).len().to_string();
                    let right = tf("tui:secret.group.members", &[("n", &count)]);
                    rows.push(Row::item(name, right, Tone::Accent));
                }
                GroupItem::Entry(i) => {
                    let entry = &self.entries[i];
                    if entry[f::GROUP_ID].is_null() && !ungrouped {
                        ungrouped = true;
                        rows.push(Row::heading(t("tui:secret.group.ungrouped")));
                    }
                    rows.push(entry_row(entry, self.marked.contains(s(entry, f::NAME)), g));
                }
            }
        }
        let footer = match (&self.confirm, &self.form) {
            (Some(pending), _) => pending.footer(),
            (None, Some((form, _))) => form.footer(),
            (None, None) => Vec::new(),
        };
        let cursor = item_row(&rows, self.cursor);
        View {
            title: t("tui:secret.group.title"),
            tabs: Vec::new(),
            banner: error_banner(&self.error),
            rows,
            cursor,
            empty: t("tui:secret.group.empty"),
            footer,
            hints: self.hints(g),
        }
    }

    fn hints(&self, g: &Glyphs) -> Vec<(String, String)> {
        if self.confirm.is_some() {
            return confirm_hints();
        }
        if self.form.is_some() {
            return form_hints();
        }
        let keys: &[(&str, &str)] = match self.items().get(self.cursor) {
            Some(GroupItem::Group { .. }) => &[
                ("R", "tui:secret.group.rename"),
                ("D", "tui:secret.group.dissolve"),
            ],
            Some(GroupItem::Entry(_)) => &[
                ("Space", "tui:secret.group.mark"),
                ("M", "tui:secret.group.move"),
            ],
            None => &[],
        };
        let mut out = vec![(g.arrows_ud.to_owned(), "tui:common.keys.select".to_owned())];
        out.extend(keys.iter().map(|(k, d)| ((*k).to_owned(), (*d).to_owned())));
        out.extend(tail_hints());
        out
    }
}

impl Default for SecretGroupsPanel {
    fn default() -> Self {
        Self::new()
    }
}

/// 变量一行：勾选框、名字、说明；右边写有没有存值。
fn entry_row(entry: &Value, marked: bool, g: &Glyphs) -> Row {
    let mark = if marked { g.check_on } else { g.check_off };
    let left = format!("{INDENT}{mark} {}", s(entry, f::NAME));
    let mut right = Vec::new();
    if let Some(description) = entry[DESCRIPTION].as_str().filter(|d| !d.is_empty()) {
        right.push(description.to_owned());
    }
    let stored = entry[AVAILABLE].as_bool() == Some(true);
    right.push(t(if stored {
        "tui:secret.group.stored"
    } else {
        "tui:secret.group.notStored"
    }));
    let tone = if stored { Tone::Strong } else { Tone::Subtle };
    Row::item(left, right.join(SEP), tone)
}
