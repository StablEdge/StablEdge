//! `/memory` 长期记忆：按范围（全部 / 账号级 / 本项目）分页签列出，`/` 搜索，`n` 新建经验记忆，
//! Enter / `e` 改正文，`k` 在深刻 / 经验之间转换，`d` 删除（先确认）。写入都带列表里的 `revision`，
//! 别处刚改过时宿主回 `MEMORY_REVISION_CONFLICT`，App 提示后重拉（同图形版设置页）。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::{list_hints, modal_footer, modal_hints, modal_key, request, Action, Modal};
use crate::i18n::{t, tf};
use crate::protocol::memory::{fields as f, methods as m, values as v};
use crate::sync_panels::form::{error_banner, Form, Pending};
use crate::sync_panels::{items_of, s, step, Row, View};
use crate::text::one_line;
use crate::theme::{Glyphs, Tone};

/// 一次拉多少条（服务层每页上限）。
const PAGE: u32 = 200;
/// 列表里正文预览多少字。
const PREVIEW: usize = 80;
/// 经验记忆转换时预填的标题多少字。
const TITLE_PREFILL: usize = 30;
/// 条目里的标题字段。
const TITLE: &str = "title";
/// 横幅里几段话之间的分隔。
const SEP: &str = " · ";

/// 列哪个范围。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    All,
    User,
    Project,
}

impl Scope {
    const ORDER: [Self; 3] = [Self::All, Self::User, Self::Project];

    fn next(self) -> Self {
        match self {
            Self::All => Self::User,
            Self::User => Self::Project,
            Self::Project => Self::All,
        }
    }
}

/// 正在输入什么。
pub enum Edit {
    Search,
    Create,
    /// 改正文：列表里那一项（`{entry, revision}`）。
    Text(Value),
    /// 转成经验记忆要一个标题。
    Title(Value),
}

pub struct MemoryPanel {
    /// 当前项目（uuid、名字）：「本项目」页签、新建时落到哪。
    pub project: Option<(String, String)>,
    /// uuid → 项目名，列表右边显示条目属于哪个项目。
    pub names: Vec<(String, String)>,
    pub scope: Scope,
    pub keyword: String,
    pub items: Vec<Value>,
    pub total: u64,
    pub cursor: usize,
    pub form: Option<(Form, Edit)>,
    pub confirm: Option<Pending>,
    pub error: Option<String>,
}

impl MemoryPanel {
    pub fn new(project: Option<(String, String)>, names: Vec<(String, String)>) -> Self {
        Self {
            project,
            names,
            scope: Scope::All,
            keyword: String::new(),
            items: Vec::new(),
            total: 0,
            cursor: 0,
            form: None,
            confirm: None,
            error: None,
        }
    }

    pub fn load(&self) -> (&'static str, Value) {
        let mut params = json!({ f::LIMIT: PAGE });
        match self.scope {
            Scope::All => {}
            Scope::User => params[f::SCOPE] = Value::from(v::SCOPE_USER),
            Scope::Project => {
                params[f::SCOPE] = Value::from(v::SCOPE_PROJECT);
                // 不在项目里时列全部项目的。
                if let Some((uuid, _)) = &self.project {
                    params[f::WORKSPACE_UUID] = Value::from(uuid.as_str());
                }
            }
        }
        if !self.keyword.is_empty() {
            params[f::KEYWORD] = Value::from(self.keyword.as_str());
        }
        (m::MEMORY_LIST, params)
    }

    pub fn fill(&mut self, result: Result<Value, String>) {
        match result {
            Ok(value) => {
                self.error = None;
                self.items = items_of(&value);
                self.total = value[f::TOTAL].as_u64().unwrap_or_default();
            }
            Err(error) => self.error = Some(error),
        }
        self.cursor = self.cursor.min(self.items.len().saturating_sub(1));
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        match modal_key(&mut self.confirm, &mut self.form, code) {
            Modal::Pass => {}
            Modal::Done(action) => return action,
            Modal::Submit(edit, value) => return self.submit(edit, value),
        }
        let item = self.items.get(self.cursor).cloned();
        match (code, item) {
            (KeyCode::Esc | KeyCode::Char('q'), _) => return Action::Close,
            (KeyCode::F(5), _) => return Action::Reload,
            (KeyCode::Up | KeyCode::Down, _) => {
                self.cursor = step(self.cursor, self.items.len(), code);
            }
            (KeyCode::Tab, _) => {
                self.scope = self.scope.next();
                self.cursor = 0;
                return Action::Reload;
            }
            (KeyCode::Char('/'), _) => {
                let label = t("tui:memory.searchLabel");
                self.form = Some((Form::single(label, &self.keyword), Edit::Search));
            }
            (KeyCode::Char('n'), _) => {
                let form = Form::single(t("tui:memory.newLabel"), "");
                self.form = Some((form, Edit::Create));
            }
            (KeyCode::Enter | KeyCode::Char('e'), Some(item)) => {
                let text = s(&item[f::ENTRY], f::TEXT).to_owned();
                let form = Form::single(t("tui:memory.textLabel"), &text);
                self.form = Some((form, Edit::Text(item)));
            }
            (KeyCode::Char('k'), Some(item)) => return self.toggle_kind(item),
            (KeyCode::Char('d') | KeyCode::Delete, Some(item)) => {
                let title = entry_title(&item[f::ENTRY]);
                self.confirm = Some(Pending {
                    text: tf("tui:memory.confirmDelete", &[("title", &title)]),
                    request: request(m::MEMORY_DELETE, delete_params(&item), "tui:memory.deleted"),
                });
            }
            _ => {}
        }
        Action::Stay
    }

    /// 深刻 → 经验要先填标题（预填正文开头）；经验 → 深刻直接改。
    fn toggle_kind(&mut self, item: Value) -> Action {
        let entry = &item[f::ENTRY];
        if s(entry, f::KIND) == v::KIND_DEEP {
            let prefill = one_line(s(entry, f::TEXT), TITLE_PREFILL);
            let form = Form::single(t("tui:memory.titleLabel"), &prefill);
            self.form = Some((form, Edit::Title(item)));
            return Action::Stay;
        }
        let params = update_params(&item, s(entry, f::TEXT), v::KIND_DEEP, None);
        Action::Call(request(m::MEMORY_UPDATE, params, "tui:memory.saved"))
    }

    fn submit(&mut self, edit: Edit, value: String) -> Action {
        let trimmed = value.trim();
        match edit {
            Edit::Search => {
                self.keyword = trimmed.to_owned();
                self.cursor = 0;
                Action::Reload
            }
            _ if trimmed.is_empty() => Action::Stay,
            Edit::Create => Action::Call(request(
                m::MEMORY_CREATE,
                self.create_params(&value),
                "tui:memory.created",
            )),
            Edit::Text(item) => {
                let entry = &item[f::ENTRY];
                if s(entry, f::TEXT) == value {
                    return Action::Stay;
                }
                let kind = s(entry, f::KIND);
                let title = (kind == v::KIND_EXPERIENCE).then(|| s(entry, TITLE));
                let params = update_params(&item, &value, kind, title);
                Action::Call(request(m::MEMORY_UPDATE, params, "tui:memory.saved"))
            }
            Edit::Title(item) => {
                let text = s(&item[f::ENTRY], f::TEXT).to_owned();
                let params = update_params(&item, &text, v::KIND_EXPERIENCE, Some(trimmed));
                Action::Call(request(m::MEMORY_UPDATE, params, "tui:memory.saved"))
            }
        }
    }

    /// 新建经验记忆（标题由服务层按正文生成）：在「本项目」页签且知道项目时落到项目，否则账号级。
    fn create_params(&self, text: &str) -> Value {
        let mut params =
            json!({ f::SCOPE: v::SCOPE_USER, f::KIND: v::KIND_EXPERIENCE, f::TEXT: text });
        if let (Scope::Project, Some((uuid, _))) = (self.scope, &self.project) {
            params[f::SCOPE] = Value::from(v::SCOPE_PROJECT);
            params[f::WORKSPACE_UUID] = Value::from(uuid.as_str());
        }
        params
    }

    fn scope_label(&self, scope: Scope) -> String {
        match (scope, &self.project) {
            (Scope::All, _) => t("tui:memory.scope.all"),
            (Scope::User, _) => t("tui:memory.scope.user"),
            (Scope::Project, Some((_, name))) => tf("tui:memory.scope.project", &[("name", name)]),
            (Scope::Project, None) => t("tui:memory.scope.projects"),
        }
    }

    /// 条目右边：属于哪个范围 / 项目。
    fn owner(&self, entry: &Value) -> String {
        let Some(uuid) = entry[f::WORKSPACE_UUID].as_str() else {
            return t("tui:memory.scope.user");
        };
        self.names
            .iter()
            .find(|(id, _)| id == uuid)
            .map_or_else(|| uuid.to_owned(), |(_, name)| name.clone())
    }

    fn banner(&self) -> Option<(String, Tone)> {
        if self.error.is_some() {
            return error_banner(&self.error);
        }
        let shown = self.items.len().to_string();
        let total = self.total.to_string();
        let mut text = tf("tui:memory.total", &[("shown", &shown), ("total", &total)]);
        if !self.keyword.is_empty() {
            text.push_str(SEP);
            text.push_str(&tf("tui:memory.keyword", &[("keyword", &self.keyword)]));
        }
        Some((text, Tone::Muted))
    }

    pub fn view(&self, g: &Glyphs) -> View {
        let rows = self
            .items
            .iter()
            .map(|item| {
                let entry = &item[f::ENTRY];
                let deep = s(entry, f::KIND) == v::KIND_DEEP;
                let kind = t(if deep {
                    "tui:memory.kind.deep"
                } else {
                    "tui:memory.kind.experience"
                });
                let left = format!("[{kind}] {}", entry_title(entry));
                let tone = if deep { Tone::Accent } else { Tone::Strong };
                Row::item(left, self.owner(entry), tone)
            })
            .collect();
        let tabs = Scope::ORDER
            .iter()
            .map(|scope| (self.scope_label(*scope), *scope == self.scope))
            .collect();
        let cursor = (!self.items.is_empty()).then_some(self.cursor);
        View {
            title: t("tui:memory.title"),
            tabs,
            banner: self.banner(),
            rows,
            cursor,
            empty: t("tui:memory.empty"),
            footer: modal_footer(&self.confirm, &self.form),
            hints: self.hints(g),
        }
    }

    fn hints(&self, g: &Glyphs) -> Vec<(String, String)> {
        if let Some(hints) = modal_hints(&self.confirm, &self.form) {
            return hints;
        }
        let mut keys = vec![
            ("/", "tui:memory.hint.search"),
            ("Tab", "tui:memory.hint.scope"),
            ("N", "tui:memory.hint.new"),
        ];
        if !self.items.is_empty() {
            keys.extend([
                ("Enter", "tui:memory.hint.edit"),
                ("K", "tui:memory.hint.kind"),
                ("D", "tui:memory.hint.delete"),
            ]);
        }
        list_hints(g, &keys)
    }
}

/// 列表里显示的标题：经验记忆用标题，深刻记忆（没有标题）用正文开头。
pub fn entry_title(entry: &Value) -> String {
    match s(entry, TITLE) {
        "" => one_line(s(entry, f::TEXT), PREVIEW),
        title => title.to_owned(),
    }
}

/// 改一条：标签整份照旧带上（服务层是整份替换），项目条目带上项目。
pub fn update_params(item: &Value, text: &str, kind: &str, title: Option<&str>) -> Value {
    let entry = &item[f::ENTRY];
    let tags = entry[f::TAGS].as_array().cloned().unwrap_or_default();
    let mut params = json!({
        f::ID: s(entry, f::ID),
        f::EXPECTED_REVISION: item[f::REVISION].clone(),
        f::KIND: kind,
        f::TEXT: text,
        f::TAGS: tags,
    });
    if let Some(title) = title {
        params[TITLE] = Value::from(title);
    }
    with_workspace(entry, params)
}

pub fn delete_params(item: &Value) -> Value {
    let entry = &item[f::ENTRY];
    let params = json!({
        f::ID: s(entry, f::ID),
        f::EXPECTED_REVISION: item[f::REVISION].clone(),
        f::CONFIRM: true,
    });
    with_workspace(entry, params)
}

/// 项目条目要带上项目 uuid。
fn with_workspace(entry: &Value, mut params: Value) -> Value {
    if let Some(uuid) = entry[f::WORKSPACE_UUID].as_str() {
        params[f::WORKSPACE_UUID] = Value::from(uuid);
    }
    params
}
