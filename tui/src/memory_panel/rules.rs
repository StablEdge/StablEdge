//! `/rules`：一个项目里的 `AGENTS.md` / `AGENTS.override.md`（同图形版设置页「项目规则」）。
//! Enter / `e` 用外部编辑器改光标所在的文件，`n` 在光标所在成员（没有就第一个成员）的根目录新建
//! `AGENTS.md`（已有就打开它）。只读、旧名文件不能改。全文不进面板，读写都在 App 里一次做完。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::{list_hints, Action, RuleTarget};
use crate::i18n::{t, tf};
use crate::protocol::memory::{fields as f, methods as m, values as v};
use crate::sync_panels::form::error_banner;
use crate::sync_panels::{s, step, Row, View};
use crate::theme::{Glyphs, Tone};

/// 右边几个标记之间的分隔。
const SEP: &str = " · ";
/// 成员名和相对路径之间。
const PATH_SEP: &str = "/";

pub struct RulesPanel {
    pub workspace_uuid: String,
    /// 项目名（面板标题里显示）。
    pub project: String,
    pub files: Vec<Value>,
    pub members: Vec<Value>,
    /// 目录太多、有读不了的目录时为 false：列表可能不全。
    pub complete: bool,
    pub cursor: usize,
    pub error: Option<String>,
}

impl RulesPanel {
    pub fn new(workspace_uuid: String, project: String) -> Self {
        Self {
            workspace_uuid,
            project,
            files: Vec::new(),
            members: Vec::new(),
            complete: true,
            cursor: 0,
            error: None,
        }
    }

    pub fn load(&self) -> (&'static str, Value) {
        (
            m::PROJECT_RULES_LIST,
            json!({ f::WORKSPACE_UUID: self.workspace_uuid }),
        )
    }

    pub fn fill(&mut self, result: Result<Value, String>) {
        match result {
            Ok(value) => {
                self.error = None;
                self.files = list(&value, f::FILES);
                self.members = list(&value, f::MEMBERS);
                self.complete = value[f::COMPLETE].as_bool() != Some(false);
            }
            Err(error) => self.error = Some(error),
        }
        self.cursor = self.cursor.min(self.files.len().saturating_sub(1));
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        match code {
            KeyCode::Esc | KeyCode::Char('q') => Action::Close,
            KeyCode::F(5) => Action::Reload,
            KeyCode::Up | KeyCode::Down => {
                self.cursor = step(self.cursor, self.files.len(), code);
                Action::Stay
            }
            KeyCode::Enter | KeyCode::Char('e') => match self.files.get(self.cursor) {
                Some(file) if file[f::EDITABLE].as_bool() == Some(true) => {
                    let member = s(file, f::REPLY_MEMBER_ID).to_owned();
                    Action::EditRule(self.target(member, s(file, f::REPLY_RELATIVE_PATH)))
                }
                Some(_) => Action::Flash(t("tui:rules.readonly")),
                None => Action::Stay,
            },
            KeyCode::Char('n') => match self.new_file_member() {
                Some(member) => Action::EditRule(self.target(member, v::DEFAULT_RULE_FILE)),
                None => Action::Flash(t("tui:rules.noMember")),
            },
            _ => Action::Stay,
        }
    }

    fn target(&self, member_id: String, relative_path: &str) -> RuleTarget {
        RuleTarget {
            workspace_uuid: self.workspace_uuid.clone(),
            member_id,
            relative_path: relative_path.to_owned(),
        }
    }

    /// 新建落在哪个成员：光标所在文件的成员，没有文件时第一个成员。
    fn new_file_member(&self) -> Option<String> {
        self.files
            .get(self.cursor)
            .or_else(|| self.members.first())
            .map(|item| s(item, f::REPLY_MEMBER_ID).to_owned())
            .filter(|id| !id.is_empty())
    }

    /// 文件一行：多成员时前面带成员名；右边是生效 / 旧名 / 只读这些标记。
    fn row(&self, file: &Value) -> Row {
        let path = s(file, f::REPLY_RELATIVE_PATH);
        let left = if self.members.len() > 1 {
            format!("{}{PATH_SEP}{path}", s(file, f::REPLY_MEMBER_NAME))
        } else {
            path.to_owned()
        };
        let effective = file[f::EFFECTIVE].as_bool() == Some(true);
        let mut marks = Vec::new();
        if effective {
            marks.push(t("tui:rules.effective"));
        }
        if file[f::DEPRECATED].as_bool() == Some(true) {
            marks.push(t("tui:rules.deprecated"));
        }
        if file[f::EDITABLE].as_bool() != Some(true) {
            marks.push(t("tui:rules.readonly"));
        }
        if self.is_remote(s(file, f::REPLY_MEMBER_ID)) {
            marks.push(t("tui:rules.remote"));
        }
        let tone = if effective { Tone::Strong } else { Tone::Muted };
        Row::item(left, marks.join(SEP), tone)
    }

    fn is_remote(&self, member_id: &str) -> bool {
        self.members
            .iter()
            .any(|m| s(m, f::REPLY_MEMBER_ID) == member_id && m[f::REMOTE].as_bool() == Some(true))
    }

    pub fn view(&self, g: &Glyphs) -> View {
        let rows = self.files.iter().map(|file| self.row(file)).collect();
        let banner = match (&self.error, self.complete) {
            (Some(_), _) => error_banner(&self.error),
            (None, false) => Some((t("tui:rules.incomplete"), Tone::Warning)),
            (None, true) => None,
        };
        let cursor = (!self.files.is_empty()).then_some(self.cursor);
        View {
            title: tf("tui:rules.title", &[("project", &self.project)]),
            tabs: Vec::new(),
            banner,
            rows,
            cursor,
            empty: t("tui:rules.empty"),
            footer: Vec::new(),
            hints: self.hints(g),
        }
    }

    fn hints(&self, g: &Glyphs) -> Vec<(String, String)> {
        let mut keys = Vec::new();
        if !self.files.is_empty() {
            keys.push(("Enter", "tui:rules.hint.edit"));
        }
        if !self.members.is_empty() {
            keys.push(("N", "tui:rules.hint.new"));
        }
        list_hints(g, &keys)
    }
}

fn list(value: &Value, key: &str) -> Vec<Value> {
    value[key].as_array().cloned().unwrap_or_default()
}
