//! `/memory thread`：当前对话的会话级记忆（同图形版「本对话记忆」面板）。Enter / `e` 改正文，
//! `d` 删除（先确认）；写入带条目里的 `revision`。宿主写成后推 `thread_memory_changed`，面板重拉。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::{list_hints, modal_footer, modal_hints, modal_key, request, Action, Modal};
use crate::i18n::{t, tf};
use crate::protocol::memory::{fields as f, methods as m};
use crate::sync_panels::form::{error_banner, Form, Pending};
use crate::sync_panels::{items_of, s, step, Row, View};
use crate::text::one_line;
use crate::theme::{Glyphs, Tone};

/// 列表里正文预览多少字。
const PREVIEW: usize = 80;

pub struct ThreadPanel {
    pub thread_id: String,
    pub items: Vec<Value>,
    pub cursor: usize,
    /// 正在改的那一条。
    pub form: Option<(Form, Value)>,
    pub confirm: Option<Pending>,
    pub error: Option<String>,
}

impl ThreadPanel {
    pub fn new(thread_id: String) -> Self {
        Self {
            thread_id,
            items: Vec::new(),
            cursor: 0,
            form: None,
            confirm: None,
            error: None,
        }
    }

    pub fn load(&self) -> (&'static str, Value) {
        (
            m::THREAD_MEMORY_LIST,
            json!({ f::THREAD_ID: self.thread_id }),
        )
    }

    pub fn fill(&mut self, result: Result<Value, String>) {
        match result {
            Ok(value) => {
                self.error = None;
                self.items = items_of(&value);
            }
            Err(error) => self.error = Some(error),
        }
        self.cursor = self.cursor.min(self.items.len().saturating_sub(1));
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        match modal_key(&mut self.confirm, &mut self.form, code) {
            Modal::Pass => {}
            Modal::Done(action) => return action,
            Modal::Submit(item, text) => return self.submit(&item, text),
        }
        let item = self.items.get(self.cursor).cloned();
        match (code, item) {
            (KeyCode::Esc | KeyCode::Char('q'), _) => return Action::Close,
            (KeyCode::F(5), _) => return Action::Reload,
            (KeyCode::Up | KeyCode::Down, _) => {
                self.cursor = step(self.cursor, self.items.len(), code);
            }
            (KeyCode::Enter | KeyCode::Char('e'), Some(item)) => {
                let form = Form::single(t("tui:memory.textLabel"), s(&item, f::TEXT));
                self.form = Some((form, item));
            }
            (KeyCode::Char('d') | KeyCode::Delete, Some(item)) => {
                let preview = one_line(s(&item, f::TEXT), PREVIEW);
                let params = json!({
                    f::THREAD_ID: self.thread_id,
                    f::ID: s(&item, f::ID),
                    f::EXPECTED_REVISION: item[f::REVISION].clone(),
                    f::CONFIRM: true,
                });
                self.confirm = Some(Pending {
                    text: tf("tui:memory.confirmDelete", &[("title", &preview)]),
                    request: request(m::THREAD_MEMORY_DELETE, params, "tui:memory.deleted"),
                });
            }
            _ => {}
        }
        Action::Stay
    }

    fn submit(&self, item: &Value, text: String) -> Action {
        if text.trim().is_empty() || s(item, f::TEXT) == text {
            return Action::Stay;
        }
        let params = json!({
            f::THREAD_ID: self.thread_id,
            f::ID: s(item, f::ID),
            f::EXPECTED_REVISION: item[f::REVISION].clone(),
            f::TEXT: text,
        });
        Action::Call(request(m::THREAD_MEMORY_UPDATE, params, "tui:memory.saved"))
    }

    pub fn view(&self, g: &Glyphs) -> View {
        let rows = self
            .items
            .iter()
            .map(|item| Row::item(one_line(s(item, f::TEXT), PREVIEW), "", Tone::Strong))
            .collect();
        let cursor = (!self.items.is_empty()).then_some(self.cursor);
        View {
            title: t("tui:memory.threadTitle"),
            tabs: Vec::new(),
            banner: error_banner(&self.error),
            rows,
            cursor,
            empty: t("tui:memory.threadEmpty"),
            footer: modal_footer(&self.confirm, &self.form),
            hints: self.hints(g),
        }
    }

    fn hints(&self, g: &Glyphs) -> Vec<(String, String)> {
        if let Some(hints) = modal_hints(&self.confirm, &self.form) {
            return hints;
        }
        let keys: &[(&str, &str)] = if self.items.is_empty() {
            &[]
        } else {
            &[
                ("Enter", "tui:memory.hint.edit"),
                ("D", "tui:memory.hint.delete"),
            ]
        };
        list_hints(g, keys)
    }
}
