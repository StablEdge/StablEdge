//! 添加服务商（W4b ②前半）：按核心的预设列表选一家（本机和自部署 / 云服务 / 其他三段，标出本机已在
//! 运行、已添加），有几种接入方式就先选一种；再填服务地址（带上预设的默认地址）和 Key（不需要的可留空），
//! 然后拉模型列表，交给选模型那一页（[`super::select`]）。
//!
//! 同图形版 `mePresetSetup.ts`：拉列表前先把 Key 写进凭据库（引用 `keychain:<要建的供应商>/1`），
//! 核心说「Key 会发往某地址、还没确认」时先问用户再信任；中途作罢就删掉这把草稿 Key。

use crossterm::event::KeyCode;
use serde_json::Value;
use zeroize::{Zeroize, Zeroizing};

use super::ask::{ask_footer, ask_hints, ask_key, confirm, hints, input, secret, Ask, Asked};
use super::core::{self, items, text, Host};
use super::discovery::{self, Draft};
use super::select;
use super::wire::{fields as f, kinds, routes, FIRST_KEY_SLOT};
use super::{Nav, Page, Step};
use crate::i18n::{t, tf};
use crate::sync_panels::form::{error_banner, item_row};
use crate::sync_panels::{step, Row, View};
use crate::theme::{Glyphs, Tone};

/// 三段，每段收哪些预设分组（同 `ME_PRESET_SECTIONS`）。
const SECTIONS: [(&str, &[&str]); 3] = [
    (
        "settings:meCore.cfg.pick.section.local",
        &[kinds::GROUP_LOCAL],
    ),
    (
        "settings:meCore.cfg.pick.section.cloud",
        &[kinds::GROUP_CLOUD],
    ),
    (
        "settings:meCore.cfg.pick.section.other",
        &[kinds::GROUP_GATEWAY, kinds::GROUP_CUSTOM],
    ),
];

/// 填完一步之后做什么。
pub enum Then {
    Url { preset: usize, connection: usize },
    Key(Box<Draft>),
    Trust(Box<Draft>, String),
}

pub struct PickPage {
    /// 按段、再按 `order` 排好的预设，以及各自落在哪一段。
    presets: Vec<(usize, Value)>,
    running: Vec<String>,
    added: Vec<String>,
    taken: Vec<String>,
    cursor: usize,
    /// 选了一家、接入方式不止一种时：在这家的接入方式里选（第几家、光标）。
    choosing: Option<(usize, usize)>,
    ask: Option<Ask<Then>>,
    error: Option<String>,
}

impl PickPage {
    pub fn new() -> Self {
        Self {
            presets: Vec::new(),
            running: Vec::new(),
            added: Vec::new(),
            taken: Vec::new(),
            cursor: 0,
            choosing: None,
            ask: None,
            error: None,
        }
    }

    pub fn load(&mut self, host: &mut dyn Host) {
        self.error = None;
        match core::get(host, routes::PRESETS) {
            Ok(body) => self.presets = sorted(items(&body)),
            Err(failure) => self.error = Some(failure.text()),
        }
        // 本机检测、已有的服务商只用来标注；读不到不挡添加。
        let local = core::get(host, routes::LOCAL_SERVICES)
            .map(|b| items(&b))
            .unwrap_or_default();
        self.running = local
            .iter()
            .filter(|svc| svc[f::RUNNING].as_bool() == Some(true))
            .map(|svc| text(svc, f::PRESET_ID).to_owned())
            .collect();
        let providers = core::get(host, routes::PROVIDERS)
            .map(|b| items(&b))
            .unwrap_or_default();
        self.taken = providers
            .iter()
            .map(|p| text(p, f::ID).to_owned())
            .collect();
        self.added = providers
            .iter()
            .map(|p| text(p, f::PRESET).to_owned())
            .collect();
    }

    pub fn key(&mut self, code: KeyCode, host: &mut dyn Host) -> Step {
        // 信任那一问作罢：草稿 Key 不留。
        let refuse = matches!(code, KeyCode::Esc | KeyCode::Char('n' | 'N'));
        if refuse
            && matches!(
                self.ask,
                Some(Ask::Confirm {
                    then: Then::Trust(..),
                    ..
                })
            )
        {
            if let Some(Ask::Confirm {
                then: Then::Trust(draft, _),
                ..
            }) = self.ask.take()
            {
                draft.drop_key(host);
            }
            return Step::default();
        }
        match ask_key(&mut self.ask, code) {
            Asked::Idle => {}
            Asked::Busy => return Step::default(),
            Asked::Confirmed(Then::Trust(draft, origin)) => {
                return self.trust(host, *draft, &origin)
            }
            Asked::Confirmed(_) => return Step::default(),
            Asked::Filled(values, then) => return self.filled(host, values, then),
        }
        if let Some((preset, at)) = self.choosing {
            return self.choose_connection(code, preset, at);
        }
        match code {
            KeyCode::Esc | KeyCode::Char('q') => Step::go(Nav::Back),
            KeyCode::F(5) => Step::go(Nav::Reload),
            KeyCode::Up | KeyCode::Down => {
                self.cursor = step(self.cursor, self.presets.len(), code);
                Step::default()
            }
            KeyCode::Enter if self.cursor < self.presets.len() => {
                match connections(&self.presets[self.cursor].1).len() {
                    0 => {}
                    1 => self.ask_url(self.cursor, 0),
                    _ => self.choosing = Some((self.cursor, 0)),
                }
                Step::default()
            }
            _ => Step::default(),
        }
    }

    fn choose_connection(&mut self, code: KeyCode, preset: usize, at: usize) -> Step {
        let count = connections(&self.presets[preset].1).len();
        match code {
            KeyCode::Esc => self.choosing = None,
            KeyCode::Up | KeyCode::Down => self.choosing = Some((preset, step(at, count, code))),
            KeyCode::Enter => {
                self.choosing = None;
                self.ask_url(preset, at);
            }
            _ => {}
        }
        Step::default()
    }

    fn ask_url(&mut self, preset: usize, connection: usize) {
        let conns = connections(&self.presets[preset].1);
        let url = conns
            .get(connection)
            .map(|c| text(c, f::BASE_URL))
            .unwrap_or_default();
        let label = t("settings:meCore.cfg.baseUrl");
        self.ask = input(label, url, Then::Url { preset, connection });
    }

    fn filled(&mut self, host: &mut dyn Host, mut values: Vec<String>, then: Then) -> Step {
        let value = Zeroizing::new(
            values
                .first()
                .map(|v| v.trim().to_owned())
                .unwrap_or_default(),
        );
        values.iter_mut().for_each(Zeroize::zeroize);
        match then {
            Then::Url { preset, connection } => {
                let (_, preset_value) = &self.presets[preset];
                let conn = connections(preset_value)[connection].clone();
                if value.is_empty() && conn[f::BASE_URL_REQUIRED].as_bool() == Some(true) {
                    self.ask_url(preset, connection);
                    return Step::flash(t("settings:meCore.cfg.baseUrlRequired"));
                }
                let draft = Draft {
                    provider_id: core::suggest_provider_id(text(preset_value, f::ID), &self.taken),
                    preset: preset_value.clone(),
                    connection: conn,
                    base_url: value.to_string(),
                    key_written: false,
                };
                let required = preset_value[f::KEY][f::REQUIRED].as_bool() == Some(true);
                let mut label = t("settings:meCore.form.key");
                if !required {
                    label = format!("{label} ({})", t("settings:meCore.cfg.key.optionalHint"));
                }
                self.ask = secret(label, Then::Key(Box::new(draft)));
                Step::default()
            }
            Then::Key(mut draft) => {
                if !value.is_empty() {
                    if let Err(failure) =
                        core::key_set(host, &draft.provider_id, FIRST_KEY_SLOT, &value)
                    {
                        return Step::flash(failure.text());
                    }
                    draft.key_written = true;
                }
                self.discover(host, *draft)
            }
            Then::Trust(..) => Step::default(),
        }
    }

    fn trust(&mut self, host: &mut dyn Host, draft: Draft, origin: &str) -> Step {
        let Some(key_ref) = draft.key_ref() else {
            return Step::default();
        };
        if let Err(failure) = core::trust(host, &key_ref, origin) {
            draft.drop_key(host);
            return Step::flash(failure.text());
        }
        self.discover(host, draft)
    }

    /// 拉模型列表：Key 要先确认地址就问；其余结果（含失败）都进选模型页，失败时那一页可手动添加。
    fn discover(&mut self, host: &mut dyn Host, draft: Draft) -> Step {
        let result = discovery::discover_draft(host, &draft);
        if let Some(origin) = discovery::untrusted_origin(&result).filter(|_| draft.key_written) {
            let text = tf("settings:meCore.cfg.trust.line", &[("origin", &origin)]);
            self.ask = confirm(text, Then::Trust(Box::new(draft), origin));
            return Step::default();
        }
        let page = select::SelectPage::for_draft(draft, result);
        Step::go(Nav::Open(Page::Select(Box::new(page))))
    }

    pub fn view(&self, _g: &Glyphs) -> View {
        if let Some((preset, at)) = self.choosing {
            return self.connections_view(preset, at);
        }
        let mut rows = Vec::new();
        let mut last = None;
        for (section, preset) in &self.presets {
            if last != Some(*section) {
                rows.push(Row::heading(t(SECTIONS[*section].0)));
                last = Some(*section);
            }
            let id = text(preset, f::ID);
            let mut right = Vec::new();
            if self.running.iter().any(|r| r == id) {
                right.push(t("settings:meCore.cfg.pick.running"));
            }
            if self.added.iter().any(|a| a == id) {
                right.push(t("settings:meCore.cfg.pick.added"));
            }
            rows.push(Row::item(
                preset_name(preset),
                right.join(" · "),
                Tone::Strong,
            ));
        }
        View {
            title: t("settings:meCore.cfg.pick.title"),
            tabs: Vec::new(),
            banner: error_banner(&self.error),
            cursor: item_row(&rows, self.cursor),
            rows,
            empty: String::new(),
            footer: ask_footer(&self.ask).unwrap_or_default(),
            hints: ask_hints(&self.ask)
                .unwrap_or_else(|| hints(&[("Enter", "tui:common.keys.select")])),
        }
    }

    fn connections_view(&self, preset: usize, at: usize) -> View {
        let preset = &self.presets[preset].1;
        let rows: Vec<Row> = connections(preset)
            .iter()
            .map(|conn| {
                let label = Some(text(conn, f::LABEL)).filter(|l| !l.is_empty());
                let name = label.unwrap_or_else(|| text(conn, f::ID)).to_owned();
                Row::item(name, text(conn, f::BASE_URL), Tone::Strong)
            })
            .collect();
        View {
            title: tf(
                "settings:meCore.cfg.connect.title",
                &[("name", &preset_name(preset))],
            ),
            tabs: Vec::new(),
            banner: None,
            cursor: Some(at),
            rows,
            empty: String::new(),
            footer: Vec::new(),
            hints: hints(&[("Enter", "tui:common.keys.select")]),
        }
    }
}

impl Default for PickPage {
    fn default() -> Self {
        Self::new()
    }
}

fn connections(preset: &Value) -> Vec<Value> {
    preset[f::CONNECTIONS]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

/// 预设按界面语言的名字：`display_names` 里当前语种 → `label` → id。
pub fn preset_name(preset: &Value) -> String {
    let local = preset[f::DISPLAY_NAMES]
        .get(crate::i18n::current_locale())
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let label = Some(text(preset, f::LABEL)).filter(|s| !s.is_empty());
    local
        .or(label)
        .unwrap_or_else(|| text(preset, f::ID))
        .to_owned()
}

/// 按三段排，段内按 `order`；不在三段里的分组放进「其他」。
fn sorted(presets: Vec<Value>) -> Vec<(usize, Value)> {
    let section_of = |preset: &Value| {
        let group = text(preset, f::GROUP);
        SECTIONS
            .iter()
            .position(|(_, groups)| groups.contains(&group))
            .unwrap_or(SECTIONS.len() - 1)
    };
    let mut out: Vec<(usize, Value)> = presets.into_iter().map(|p| (section_of(&p), p)).collect();
    out.sort_by_key(|(section, preset)| (*section, preset[f::ORDER].as_i64().unwrap_or(i64::MAX)));
    out
}
