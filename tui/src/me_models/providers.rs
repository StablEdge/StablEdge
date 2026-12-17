//! 服务商列表（W4b ①）：核心状态与重试、每家服务商的名字、状态、Key 和模型数；测试、停用 / 启用、
//! 删除（连同下面的模型和本应用写进凭据库的 Key，同图形版 `removeMeProvider`）。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::ask::{ask_footer, ask_hints, ask_key, confirm, hints, Ask, Asked};
use super::core::{self, items, text, Failure, Host};
use super::wire::{fields as f, http, methods, routes, status as st, PAGE_SIZE_MAX};
use super::{Nav, Page, Step};
use crate::i18n::{t, tf};
use crate::sync_panels::form::error_banner;
use crate::sync_panels::{step, Row, View};
use crate::theme::{Glyphs, Tone};

pub struct ProvidersPage {
    /// `me.status` 的应答。
    status: Value,
    providers: Vec<Value>,
    presets: Vec<Value>,
    types: Vec<Value>,
    cursor: usize,
    error: Option<String>,
    ask: Option<Ask<String>>,
}

impl ProvidersPage {
    pub fn new() -> Self {
        Self {
            status: Value::Null,
            providers: Vec::new(),
            presets: Vec::new(),
            types: Vec::new(),
            cursor: 0,
            error: None,
            ask: None,
        }
    }

    pub fn set_status(&mut self, status: Value) {
        self.status = status;
    }

    pub fn ready(&self) -> bool {
        core::core_banner(&self.status).is_none() && !self.status.is_null()
    }

    /// 核心就绪、读到了列表且一家都没有（首次启动直接进添加）。
    pub fn ready_and_empty(&self) -> bool {
        self.ready() && self.error.is_none() && self.providers.is_empty()
    }

    pub fn load(&mut self, host: &mut dyn Host) {
        self.error = None;
        if let Ok(status) = host.call(methods::STATUS, json!({})) {
            self.status = status;
        }
        if !self.ready() {
            self.providers.clear();
            return;
        }
        match core::get(host, routes::PROVIDERS) {
            Ok(body) => self.providers = items(&body),
            Err(failure) => self.error = Some(load_failed(&failure)),
        }
        // 预设、类型只用来取显示名，读不到就用存着的名字。
        self.presets = core::get(host, routes::PRESETS)
            .map(|b| items(&b))
            .unwrap_or_default();
        self.types = core::get(host, routes::PROVIDER_TYPES)
            .map(|b| items(&b))
            .unwrap_or_default();
        self.cursor = self.cursor.min(self.providers.len().saturating_sub(1));
    }

    pub fn name_of(&self, provider: &Value) -> String {
        display_name(provider, &self.presets, &self.types)
    }

    pub fn key(&mut self, code: KeyCode, host: &mut dyn Host) -> Step {
        match ask_key(&mut self.ask, code) {
            Asked::Idle => {}
            Asked::Busy => return Step::default(),
            Asked::Confirmed(id) => return self.remove(host, &id),
            Asked::Filled(..) => return Step::default(),
        }
        match code {
            KeyCode::Esc | KeyCode::Char('q') => return Step::go(Nav::Close),
            KeyCode::F(5) => return Step::go(Nav::Reload),
            KeyCode::Up | KeyCode::Down => {
                self.cursor = step(self.cursor, self.providers.len(), code);
                return Step::default();
            }
            KeyCode::Char('r') if !self.ready() => return restart(host),
            KeyCode::Char('a') if self.ready() => return Step::go(Nav::Open(open_pick())),
            _ => {}
        }
        let Some(provider) = self.providers.get(self.cursor).cloned() else {
            return Step::default();
        };
        let id = text(&provider, f::ID).to_owned();
        let name = self.name_of(&provider);
        match code {
            KeyCode::Enter => Step::go(Nav::Open(super::detail::open(&id, name))),
            KeyCode::Char('t') => Step::flash(core::test_text(core::post(
                host,
                &format!("{}/{}", core::provider_path(&id), routes::TEST),
                json!({}),
            ))),
            KeyCode::Char('e') => toggle(host, &provider, &name),
            KeyCode::Char('x') | KeyCode::Delete => {
                let count = provider[f::MODEL_COUNT].as_u64().unwrap_or_default();
                let text = if count > 0 {
                    tf(
                        "settings:meCore.provider.deleteConfirmModels",
                        &[("count", &count.to_string())],
                    )
                } else {
                    tf("tui:meModels.deleteConfirm", &[("name", &name)])
                };
                self.ask = confirm(text, id);
                Step::default()
            }
            _ => Step::default(),
        }
    }

    fn remove(&mut self, host: &mut dyn Host, id: &str) -> Step {
        let name = self
            .providers
            .iter()
            .find(|p| text(p, f::ID) == id)
            .map(|p| self.name_of(p))
            .unwrap_or_else(|| id.to_owned());
        match remove_provider(host, id) {
            Ok(()) => Step::then(Nav::Reload, tf("tui:meModels.deleted", &[("name", &name)])),
            Err(failure) => Step::then(Nav::Reload, failure.text()),
        }
    }

    pub fn view(&self, _g: &Glyphs) -> View {
        let rows: Vec<Row> = self
            .providers
            .iter()
            .map(|provider| {
                let state = text(provider, f::STATUS);
                Row::item(self.name_of(provider), summary(provider), tone_of(state))
            })
            .collect();
        let banner = core::core_banner(&self.status)
            .map(|text| (text, Tone::Warning))
            .or_else(|| error_banner(&self.error));
        let keys: &[(&str, &str)] = if self.ready() {
            &[
                ("A", "settings:meCore.providers.add"),
                ("Enter", "tui:common.keys.select"),
                ("T", "settings:meCore.provider.test"),
                ("E", "tui:syncPanels.hint.toggle"),
                ("X", "settings:meCore.provider.delete"),
            ]
        } else {
            &[("R", "settings:meCore.status.retry")]
        };
        View {
            title: t("tui:meModels.title"),
            tabs: Vec::new(),
            banner,
            cursor: (!rows.is_empty()).then_some(self.cursor),
            rows,
            empty: if self.ready() {
                t("settings:meCore.providers.empty")
            } else {
                String::new()
            },
            footer: ask_footer(&self.ask).unwrap_or_default(),
            hints: ask_hints(&self.ask).unwrap_or_else(|| hints(keys)),
        }
    }
}

impl Default for ProvidersPage {
    fn default() -> Self {
        Self::new()
    }
}

fn load_failed(failure: &Failure) -> String {
    tf(
        "settings:meCore.providers.loadFailed",
        &[("message", &failure.text())],
    )
}

/// 显示名：按预设、类型取（[`core::provider_name`]）。
pub fn display_name(provider: &Value, presets: &[Value], types: &[Value]) -> String {
    let preset = presets.iter().find(|preset| {
        text(preset, f::ID) == text(provider, f::PRESET) && !text(provider, f::PRESET).is_empty()
    });
    let type_label = types
        .iter()
        .find(|ty| text(ty, f::TYPE) == text(provider, f::TYPE))
        .map(|ty| text(ty, f::LABEL));
    core::provider_name(provider, preset, type_label)
}

/// 状态的说法（`ok` / `error` / `disabled` / `pending_trust`）。
pub fn status_label(state: &str) -> String {
    match state {
        "" => String::new(),
        state => crate::sync_panels::label_or_raw("settings:meCore.provider.status.", state),
    }
}

pub fn tone_of(state: &str) -> Tone {
    match state {
        st::OK => Tone::Strong,
        st::DISABLED => Tone::Muted,
        st::PENDING_TRUST => Tone::Warning,
        _ => Tone::Danger,
    }
}

/// 右侧：「正常 · 2 把 Key，3 个模型」。
fn summary(provider: &Value) -> String {
    let count = |key| provider[key].as_u64().unwrap_or_default().to_string();
    let keys = tf(
        "settings:meCore.provider.keyCount",
        &[("count", &count(f::KEY_COUNT))],
    );
    let models = tf(
        "settings:meCore.provider.modelCount",
        &[("count", &count(f::MODEL_COUNT))],
    );
    let parts = tf(
        "settings:meCore.provider.summaryParts",
        &[("keys", &keys), ("models", &models)],
    );
    format!("{} · {parts}", status_label(text(provider, f::STATUS)))
}

fn restart(host: &mut dyn Host) -> Step {
    match host.call(methods::RESTART, json!({})) {
        Ok(status) => Step {
            nav: Nav::Reload,
            flash: core::core_banner(&status),
        },
        Err(error) => Step::flash(error.to_string()),
    }
}

fn toggle(host: &mut dyn Host, provider: &Value, name: &str) -> Step {
    let enabled = provider[f::ENABLED].as_bool() != Some(false);
    let path = core::provider_path(text(provider, f::ID));
    match core::patch(host, &path, json!({ f::ENABLED: !enabled })) {
        Ok(_) if enabled => Step::then(Nav::Reload, tf("tui:meModels.disabled", &[("name", name)])),
        Ok(_) => Step::then(Nav::Reload, tf("tui:meModels.enabled", &[("name", name)])),
        Err(failure) => Step::then(Nav::Reload, failure.text()),
    }
}

/// 「添加服务商」页（压栈时读预设、本机服务、已有的服务商；读不到预设在页上提示）。
pub fn open_pick() -> Page {
    Page::Pick(Box::default())
}

/// 删服务商：先删它下面的模型，再删供应商，最后删本应用替它写进凭据库的 Key（同 `removeMeProvider`）。
/// 中途失败就停：已删的不恢复，重读后再删一次即可接着删。
pub fn remove_provider(host: &mut dyn Host, id: &str) -> Result<(), Failure> {
    let query = json!({ f::PROVIDER: id, f::PAGE_SIZE: PAGE_SIZE_MAX });
    let models = items(&core::config(
        host,
        http::GET,
        routes::MODELS,
        Some(query),
        None,
    )?);
    for model in models {
        core::delete(host, &core::model_path(text(&model, f::MODEL_ID)))?;
    }
    let keys = items(&core::get(host, &core::keys_path(id))?);
    core::delete(host, &core::provider_path(id))?;
    for key in &keys {
        if let Some((owner, slot)) = core::parse_key_ref(text(key, f::KEY_REF)) {
            if owner == id {
                core::key_delete(host, owner, slot);
            }
        }
    }
    Ok(())
}
