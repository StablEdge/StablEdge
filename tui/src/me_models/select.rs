//! 选模型（W4b ②后半）：拉到的模型列表打勾，或手动输入模型名，然后保存。
//!
//! 两种来路：添加服务商（草稿，保存时先建服务商，再一次加模型，再测连接，同 `savePresetProvider`）；
//! 已有服务商的「添加模型」（只加模型）。默认勾哪些同 `defaultSelection`：本机服务的对话模型、
//! 核心按预设补过字段的模型；已添加的和非对话模型不勾。

use crossterm::event::KeyCode;
use serde_json::{json, Value};
use zeroize::Zeroize;

use super::ask::{ask_footer, ask_hints, ask_key, hints, input, Ask, Asked};
use super::core::{self, text, Failure, Host};
use super::discovery::{
    bulk_create, bulk_input, discovery_error, is_chat, save_draft, tags, Draft,
};
use super::wire::{fields as f, kinds, routes};
use super::{Nav, Step};
use crate::i18n::{t, tf};
use crate::sync_panels::form::error_banner;
use crate::sync_panels::{step, Row, View};
use crate::theme::{Glyphs, Tone};

/// 一行：拉到的或手填的模型。
struct Choice {
    model: Value,
    picked: bool,
    manual: bool,
}

enum Origin {
    Draft(Box<Draft>),
    Provider { id: String, name: String },
}

pub struct SelectPage {
    origin: Origin,
    choices: Vec<Choice>,
    cursor: usize,
    /// 拉列表失败的说明（可手动添加）。
    error: Option<String>,
    truncated: bool,
    ask: Option<Ask<()>>,
    /// 草稿已经建成服务商（保存到一半失败）：再按保存只补模型。
    created: bool,
}

impl SelectPage {
    pub fn for_draft(draft: Draft, result: Result<Value, Failure>) -> Self {
        let local = text(&draft.preset, f::GROUP) == kinds::GROUP_LOCAL;
        let mut page = Self::empty(Origin::Draft(Box::new(draft)));
        page.fill(result, local);
        page
    }

    /// 已有服务商「添加模型」：按服务商拉列表。
    pub fn for_provider(host: &mut dyn Host, id: &str, name: String, local: bool) -> Self {
        let result = core::post(host, routes::DISCOVERY, json!({ f::PROVIDER_ID: id }));
        let mut page = Self::empty(Origin::Provider {
            id: id.to_owned(),
            name,
        });
        page.fill(result, local);
        page
    }

    fn empty(origin: Origin) -> Self {
        Self {
            origin,
            choices: Vec::new(),
            cursor: 0,
            error: None,
            truncated: false,
            ask: None,
            created: false,
        }
    }

    fn fill(&mut self, result: Result<Value, Failure>, local: bool) {
        let body = match result {
            Ok(body) => body,
            Err(failure) => {
                self.error = Some(failure.text());
                return;
            }
        };
        if body[f::OK].as_bool() != Some(true) {
            self.error = Some(discovery_error(&body[f::ERROR]));
            return;
        }
        self.truncated = body[f::TRUNCATED].as_bool() == Some(true);
        let models = body[f::MODELS].as_array().cloned().unwrap_or_default();
        self.choices = models
            .into_iter()
            .map(|model| {
                let picked = is_chat(&model)
                    && text(&model, f::CONFIGURED_AS).is_empty()
                    && (local || text(&model, f::HINT_SOURCE) == kinds::HINT_FROM_PRESET);
                Choice {
                    model,
                    picked,
                    manual: false,
                }
            })
            .collect();
    }

    fn selectable(choice: &Choice) -> bool {
        text(&choice.model, f::CONFIGURED_AS).is_empty()
    }

    fn picked(&self) -> Vec<Value> {
        self.choices
            .iter()
            .filter(|c| c.picked)
            .map(|c| match c.manual {
                true => json!({ f::PROVIDER_MODEL_NAME: text(&c.model, f::ID) }),
                false => bulk_input(&c.model),
            })
            .collect()
    }

    fn name(&self) -> String {
        match &self.origin {
            Origin::Draft(draft) => super::pick::preset_name(&draft.preset),
            Origin::Provider { name, .. } => name.clone(),
        }
    }

    pub fn key(&mut self, code: KeyCode, host: &mut dyn Host) -> Step {
        match ask_key(&mut self.ask, code) {
            Asked::Idle => {}
            Asked::Busy | Asked::Confirmed(()) => return Step::default(),
            Asked::Filled(mut values, ()) => {
                let name = values
                    .first()
                    .map(|v| v.trim().to_owned())
                    .unwrap_or_default();
                values.iter_mut().for_each(Zeroize::zeroize);
                self.add_manual(name);
                return Step::default();
            }
        }
        match code {
            KeyCode::Esc => {
                if let Origin::Draft(draft) = &self.origin {
                    if !self.created {
                        draft.drop_key(host);
                    }
                }
                Step::go(if self.created { Nav::Root } else { Nav::Back })
            }
            KeyCode::Up | KeyCode::Down => {
                self.cursor = step(self.cursor, self.choices.len(), code);
                Step::default()
            }
            KeyCode::Char(' ') => {
                if let Some(choice) = self
                    .choices
                    .get_mut(self.cursor)
                    .filter(|c| Self::selectable(c))
                {
                    choice.picked = !choice.picked;
                }
                Step::default()
            }
            KeyCode::Char('a') => {
                let all = self
                    .choices
                    .iter()
                    .filter(|c| Self::selectable(c))
                    .all(|c| c.picked);
                for choice in self.choices.iter_mut().filter(|c| Self::selectable(c)) {
                    choice.picked = !all;
                }
                Step::default()
            }
            KeyCode::Char('m') => {
                self.ask = input(t("settings:meCore.cfg.manual.placeholder"), "", ());
                Step::default()
            }
            KeyCode::Enter => self.save(host),
            _ => Step::default(),
        }
    }

    fn add_manual(&mut self, name: String) {
        if name.is_empty() {
            return;
        }
        if let Some(at) = self
            .choices
            .iter()
            .position(|c| text(&c.model, f::ID) == name)
        {
            self.cursor = at;
            if Self::selectable(&self.choices[at]) {
                self.choices[at].picked = true;
            }
            return;
        }
        self.choices.push(Choice {
            model: json!({ f::ID: name }),
            picked: true,
            manual: true,
        });
        self.cursor = self.choices.len() - 1;
    }

    fn save(&mut self, host: &mut dyn Host) -> Step {
        let models = self.picked();
        match &self.origin {
            Origin::Provider { id, .. } => {
                if models.is_empty() {
                    return Step::default();
                }
                match bulk_create(host, id, models) {
                    Ok(()) => Step::then(Nav::Back, t("settings:meCore.form.saved")),
                    Err(failure) => Step::flash(failure.text()),
                }
            }
            Origin::Draft(draft) if self.created => {
                match bulk_create(host, &draft.provider_id, models) {
                    Ok(()) => Step::then(Nav::Root, t("settings:meCore.form.saved")),
                    Err(failure) => Step::flash(partial(&failure)),
                }
            }
            Origin::Draft(draft) => match save_draft(host, draft, models) {
                Ok(done) => Step::then(Nav::Root, done),
                Err((created, failure)) => {
                    self.created = created;
                    let text = if created {
                        partial(&failure)
                    } else {
                        tf(
                            "settings:meCore.form.failed",
                            &[("message", &failure.text())],
                        )
                    };
                    Step::flash(text)
                }
            },
        }
    }

    pub fn view(&self, _g: &Glyphs) -> View {
        let rows: Vec<Row> = self
            .choices
            .iter()
            .map(|choice| {
                let mark = if choice.picked { "[x]" } else { "[ ]" };
                let label = Some(text(&choice.model, f::LABEL)).filter(|l| !l.is_empty());
                let name = label.unwrap_or_else(|| text(&choice.model, f::ID));
                let tone = if !Self::selectable(choice) || !is_chat(&choice.model) {
                    Tone::Muted
                } else {
                    Tone::Strong
                };
                Row::item(format!("{mark} {name}"), tags(&choice.model), tone)
            })
            .collect();
        let count = self.choices.iter().filter(|c| c.picked).count().to_string();
        let banner = error_banner(&self.error).or_else(|| {
            self.truncated
                .then(|| (t("settings:meCore.cfg.model.truncated"), Tone::Subtle))
        });
        View {
            title: tf(
                "settings:meCore.cfg.select.title",
                &[("name", &self.name())],
            ),
            tabs: Vec::new(),
            banner,
            cursor: (!rows.is_empty()).then_some(self.cursor),
            rows,
            empty: t("tui:meModels.manualOnly"),
            footer: ask_footer(&self.ask).unwrap_or_else(|| {
                vec![(
                    tf("settings:meCore.cfg.add.selected", &[("count", &count)]),
                    Tone::Subtle,
                )]
            }),
            hints: ask_hints(&self.ask).unwrap_or_else(|| {
                hints(&[
                    ("Space", "tui:syncPanels.hint.toggle"),
                    ("A", "settings:meCore.cfg.select.allShown"),
                    ("M", "settings:meCore.cfg.connect.manual"),
                    ("Enter", "settings:meCore.cfg.save"),
                ])
            }),
        }
    }
}

fn partial(failure: &Failure) -> String {
    tf(
        "settings:meCore.form.partial",
        &[("message", &failure.text())],
    )
}
