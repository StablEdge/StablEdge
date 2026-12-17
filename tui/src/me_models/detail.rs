//! 服务商详情（W4b ③）：名字、服务地址、状态（启停、测试、删除）、地址未确认时的来源信任、
//! Key 池（加、测、启停、删）、下面的模型（进模型详情、启停、测试）和「添加模型」。
//! 每一行都是一个对象，按键作用在光标那一行上：Enter 主操作，T 测试，E 启停，X 删除。
//! 具体的写入在 [`super::detail_ops`]。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::ask::{ask_footer, ask_hints, ask_key, confirm, hints, input, secret, Ask, Asked};
use super::core::{self, items, text, Host};
use super::detail_ops as ops;
use super::providers::{status_label, tone_of};
use super::wire::{fields as f, http, kinds, routes, status as st, PAGE_SIZE_MAX};
use super::{Nav, Page, Step};
use crate::i18n::{t, tf};
use crate::sync_panels::form::{error_banner, item_row};
use crate::sync_panels::{Row, View};
use crate::theme::{Glyphs, Tone};

/// 光标能停的一行。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Line {
    Name,
    Url,
    State,
    Key(usize),
    AddKey,
    Model(usize),
    AddModel,
}

/// 交互交出后做什么。
pub enum Then {
    Rename,
    Url,
    AddKey,
    DeleteProvider,
    DeleteKey(usize),
    Trust,
}

pub struct DetailPage {
    id: String,
    name: String,
    provider: Value,
    keys: Vec<Value>,
    models: Vec<Value>,
    /// 预设是本机服务（拉到的对话模型默认全勾）。
    local: bool,
    cursor: usize,
    error: Option<String>,
    ask: Option<Ask<Then>>,
}

pub fn open(id: &str, name: String) -> Page {
    Page::Detail(Box::new(DetailPage {
        id: id.to_owned(),
        name,
        provider: Value::Null,
        keys: Vec::new(),
        models: Vec::new(),
        local: false,
        cursor: 0,
        error: None,
        ask: None,
    }))
}

impl DetailPage {
    pub fn load(&mut self, host: &mut dyn Host) {
        self.error = None;
        match core::get(host, &core::provider_path(&self.id)) {
            Ok(provider) => self.provider = provider,
            Err(failure) => self.error = Some(failure.text()),
        }
        self.keys = core::get(host, &core::keys_path(&self.id))
            .map(|b| items(&b))
            .unwrap_or_default();
        let query = json!({ f::PROVIDER: self.id, f::PAGE_SIZE: PAGE_SIZE_MAX });
        self.models = core::config(host, http::GET, routes::MODELS, Some(query), None)
            .map(|b| items(&b))
            .unwrap_or_default();
        let presets = core::get(host, routes::PRESETS)
            .map(|b| items(&b))
            .unwrap_or_default();
        let types = core::get(host, routes::PROVIDER_TYPES)
            .map(|b| items(&b))
            .unwrap_or_default();
        if !self.provider.is_null() {
            self.name = super::providers::display_name(&self.provider, &presets, &types);
        }
        let preset = text(&self.provider, f::PRESET);
        self.local = presets
            .iter()
            .any(|p| text(p, f::ID) == preset && text(p, f::GROUP) == kinds::GROUP_LOCAL);
        self.cursor = self.cursor.min(self.lines().len().saturating_sub(1));
    }

    fn lines(&self) -> Vec<Line> {
        let mut out = vec![Line::Name, Line::Url, Line::State];
        out.extend((0..self.keys.len()).map(Line::Key));
        out.push(Line::AddKey);
        out.extend((0..self.models.len()).map(Line::Model));
        out.push(Line::AddModel);
        out
    }

    fn line(&self) -> Option<Line> {
        self.lines().get(self.cursor).copied()
    }

    fn base_url(&self) -> &str {
        text(&self.provider[f::CONFIG], f::BASE_URL)
    }

    pub fn key(&mut self, code: KeyCode, host: &mut dyn Host) -> Step {
        match ask_key(&mut self.ask, code) {
            Asked::Idle => {}
            Asked::Busy => return Step::default(),
            Asked::Confirmed(then) => return self.confirmed(host, then),
            Asked::Filled(values, then) => return self.filled(host, values, then),
        }
        match code {
            KeyCode::Esc => return Step::go(Nav::Back),
            KeyCode::F(5) => return Step::go(Nav::Reload),
            KeyCode::Up | KeyCode::Down => {
                self.cursor = crate::sync_panels::step(self.cursor, self.lines().len(), code);
                return Step::default();
            }
            KeyCode::Char('y') if text(&self.provider, f::STATUS) == st::PENDING_TRUST => {
                self.ask = confirm(ops::trust_text(&self.provider), Then::Trust);
                return Step::default();
            }
            _ => {}
        }
        let Some(line) = self.line() else {
            return Step::default();
        };
        match (line, code) {
            (Line::Name, KeyCode::Enter) => {
                self.ask = input(t("settings:meCore.form.name"), &self.name, Then::Rename);
            }
            (Line::Url, KeyCode::Enter) => {
                let label = t("settings:meCore.detail.baseUrl");
                self.ask = input(label, self.base_url(), Then::Url);
            }
            (Line::State, KeyCode::Char('t')) => {
                return Step::flash(ops::test_provider(host, &self.id))
            }
            (Line::State, KeyCode::Enter | KeyCode::Char('e')) => {
                return ops::toggle(host, &core::provider_path(&self.id), &self.provider);
            }
            (Line::State, KeyCode::Char('x') | KeyCode::Delete) => {
                let count = self.models.len().to_string();
                let text = tf(
                    "settings:meCore.provider.deleteConfirmModels",
                    &[("count", &count)],
                );
                self.ask = confirm(text, Then::DeleteProvider);
            }
            (Line::AddKey, KeyCode::Enter) => {
                self.ask = secret(t("settings:meCore.keys.addKey"), Then::AddKey);
            }
            (Line::Key(i), KeyCode::Char('t')) => {
                return Step::flash(ops::test_key(host, &self.id, &self.keys[i]))
            }
            (Line::Key(i), KeyCode::Enter | KeyCode::Char('e')) => {
                let path = core::key_path(&self.id, text(&self.keys[i], f::KEY_REF));
                return ops::toggle(host, &path, &self.keys[i]);
            }
            (Line::Key(i), KeyCode::Char('x') | KeyCode::Delete) => {
                self.ask = confirm(t("settings:meCore.keys.deleteConfirm"), Then::DeleteKey(i));
            }
            (Line::Model(i), KeyCode::Enter) => {
                let id = text(&self.models[i], f::MODEL_ID);
                return Step::go(Nav::Open(super::model::open(id)));
            }
            (Line::Model(i), KeyCode::Char('t')) => {
                return Step::flash(ops::test_model(host, &self.models[i]))
            }
            (Line::Model(i), KeyCode::Char('e')) => {
                let path = core::model_path(text(&self.models[i], f::MODEL_ID));
                return ops::toggle(host, &path, &self.models[i]);
            }
            (Line::AddModel, KeyCode::Enter) => {
                let page = super::select::SelectPage::for_provider(
                    host,
                    &self.id,
                    self.name.clone(),
                    self.local,
                );
                return Step::go(Nav::Open(Page::Select(Box::new(page))));
            }
            _ => {}
        }
        Step::default()
    }

    fn confirmed(&mut self, host: &mut dyn Host, then: Then) -> Step {
        match then {
            Then::DeleteProvider => match super::providers::remove_provider(host, &self.id) {
                Ok(()) => Step::then(
                    Nav::Root,
                    tf("tui:meModels.deleted", &[("name", &self.name)]),
                ),
                Err(failure) => Step::then(Nav::Reload, failure.text()),
            },
            Then::DeleteKey(i) => ops::delete_key(host, &self.id, &self.keys[i]),
            Then::Trust => ops::trust_blocked(host, &self.provider),
            _ => Step::default(),
        }
    }

    fn filled(&mut self, host: &mut dyn Host, values: Vec<String>, then: Then) -> Step {
        // Key 明文：用完随 `Zeroizing` 清零。
        let values = zeroize::Zeroizing::new(values);
        let value = values.first().map(|v| v.trim()).unwrap_or_default();
        match then {
            Then::Rename if value.is_empty() || value == self.name => Step::default(),
            Then::Rename => ops::rename(host, &self.id, value),
            Then::Url => ops::set_url(host, &self.id, &self.provider, value),
            Then::AddKey if value.is_empty() => Step::default(),
            Then::AddKey => ops::add_key(host, &self.id, &self.keys, value),
            _ => Step::default(),
        }
    }

    pub fn view(&self, _g: &Glyphs) -> View {
        let mut rows = Vec::new();
        for line in self.lines() {
            match line {
                Line::Key(0) | Line::AddKey if !rows.iter().any(|r: &Row| r.heading) => {
                    rows.push(Row::heading(t("settings:meCore.keys.title")));
                }
                Line::Model(0) => rows.push(Row::heading(t("settings:meCore.cfg.model.title"))),
                Line::AddModel if self.models.is_empty() => {
                    rows.push(Row::heading(t("settings:meCore.cfg.model.title")));
                }
                _ => {}
            }
            rows.push(self.row(line));
        }
        View {
            title: self.name.clone(),
            tabs: Vec::new(),
            banner: error_banner(&self.error).or_else(|| ops::banner(&self.provider)),
            cursor: item_row(&rows, self.cursor),
            rows,
            empty: String::new(),
            footer: ask_footer(&self.ask).unwrap_or_default(),
            hints: ask_hints(&self.ask).unwrap_or_else(|| hints(&self.keys_for(self.line()))),
        }
    }

    fn row(&self, line: Line) -> Row {
        match line {
            Line::Name => Row::item(
                t("settings:meCore.form.name"),
                self.name.clone(),
                Tone::Strong,
            ),
            Line::Url => {
                let url = Some(self.base_url()).filter(|u| !u.is_empty());
                let shown = url.unwrap_or_else(|| text(&self.provider, f::EFFECTIVE_ORIGIN));
                Row::item(t("settings:meCore.detail.baseUrl"), shown, Tone::Strong)
            }
            Line::State => {
                let state = text(&self.provider, f::STATUS);
                Row::item(t("tui:meModels.state"), status_label(state), tone_of(state))
            }
            Line::Key(i) => ops::key_row(i, &self.keys[i]),
            Line::AddKey => Row::item(
                format!("+ {}", t("settings:meCore.keys.addKey")),
                "",
                Tone::Accent,
            ),
            Line::Model(i) => ops::model_row(&self.models[i]),
            Line::AddModel => Row::item(
                format!("+ {}", t("settings:meCore.cfg.manage.add")),
                "",
                Tone::Accent,
            ),
        }
    }

    fn keys_for(&self, line: Option<Line>) -> Vec<(&'static str, &'static str)> {
        let mut keys = match line {
            Some(Line::Name | Line::Url | Line::AddKey | Line::AddModel) => {
                vec![("Enter", "tui:common.keys.select")]
            }
            Some(Line::State) => vec![
                ("T", "settings:meCore.provider.test"),
                ("E", "tui:syncPanels.hint.toggle"),
                ("X", "settings:meCore.provider.delete"),
            ],
            Some(Line::Key(_)) => vec![
                ("T", "settings:meCore.provider.test"),
                ("E", "tui:syncPanels.hint.toggle"),
                ("X", "settings:meCore.provider.delete"),
            ],
            Some(Line::Model(_)) => vec![
                ("Enter", "tui:common.keys.select"),
                ("T", "settings:meCore.provider.test"),
                ("E", "tui:syncPanels.hint.toggle"),
            ],
            None => Vec::new(),
        };
        if text(&self.provider, f::STATUS) == st::PENDING_TRUST {
            keys.push(("Y", "settings:meCore.provider.trust"));
        }
        keys
    }
}
