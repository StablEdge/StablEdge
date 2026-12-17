//! 模型详情（W4b ④）：显示名、上游模型名、上下文窗口、最大输出（同图形版 `meModelAttrs.ts`：
//! 手填的值记进 `config.user_overrides`，刷新模型不覆盖；最大输出清空 = 回到默认）、启停、测试、删除。
//! 价格（⑤）另做。

use crossterm::event::KeyCode;
use serde_json::{json, Map, Value};

use super::ask::{ask_footer, ask_hints, ask_key, confirm, hints, input, Ask, Asked};
use super::core::{self, text, Host};
use super::detail_ops::{test_model, toggle};
use super::discovery::context_label;
use super::providers::{status_label, tone_of};
use super::wire::{fields as f, kinds, status as st};
use super::{Nav, Page, Step};
use crate::i18n::{t, tf};
use crate::sync_panels::form::{error_banner, item_row};
use crate::sync_panels::{Row, View};
use crate::theme::{Glyphs, Tone};

const OVERRIDES: &str = "user_overrides";
const OUTPUT_SOURCE: &str = "max_output_tokens_source";
const EFFECTIVE_OUTPUT: &str = "effective_max_output_tokens";
/// 最大输出没填时核心按什么取（MH `max_output_tokens_source`）。
const SOURCE_TABLE: &str = "table";
const SOURCE_CONTEXT_HALF: &str = "context_half";
const SOURCE_UPSTREAM: &str = "upstream_default";
/// 窗口没填时按这个值估算（同 `ME_ESTIMATED_CONTEXT_WINDOW`）。
const ESTIMATED_CONTEXT: u64 = 128_000;
/// MH `_LLM_INT_RANGES`。
const CONTEXT_RANGE: (u64, u64) = (1024, 10_000_000);
const OUTPUT_RANGE: (u64, u64) = (1, 1_000_000);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Line {
    Name,
    Upstream,
    Context,
    Output,
    State,
    Delete,
}

const LINES: [Line; 6] = [
    Line::Name,
    Line::Upstream,
    Line::Context,
    Line::Output,
    Line::State,
    Line::Delete,
];

pub enum Then {
    Name,
    Context,
    Output,
    Delete,
}

pub struct ModelPage {
    id: String,
    model: Value,
    cursor: usize,
    error: Option<String>,
    ask: Option<Ask<Then>>,
}

pub fn open(id: &str) -> Page {
    Page::Model(Box::new(ModelPage {
        id: id.to_owned(),
        model: Value::Null,
        cursor: 0,
        error: None,
        ask: None,
    }))
}

/// `128000` / `128K` / `1M` → token 数；超范围或写法不对为 `None`（同 `parseTokensInput`）。
pub fn parse_tokens(input: &str, (min, max): (u64, u64)) -> Option<u64> {
    let raw: String = input.trim().replace(',', "").to_lowercase();
    let (number, scale) = match raw.strip_suffix('m') {
        Some(n) => (n, 1_000_000.0),
        None => raw
            .strip_suffix('k')
            .map_or((raw.as_str(), 1.0), |n| (n, 1000.0)),
    };
    let value: f64 = number
        .trim()
        .parse()
        .ok()
        .filter(|v: &f64| v.is_finite() && *v >= 0.0)?;
    let tokens = (value * scale).round() as u64;
    (min..=max).contains(&tokens).then_some(tokens)
}

fn positive(value: &Value) -> Option<u64> {
    value.as_u64().filter(|n| *n > 0)
}

/// 已保存模型的标签（同 `savedModelTags`）：上下文、最大输出（手填或能力表的）、工具、看图、思考。
pub fn saved_tags(model: &Value) -> String {
    let modality = text(model, f::MODALITY);
    if !modality.is_empty() && modality != kinds::LLM {
        return t("settings:meCore.cfg.kind.audio");
    }
    let config = &model[f::CONFIG];
    let mut parts = Vec::new();
    if let Some(n) = positive(&config[f::CONTEXT_WINDOW]) {
        parts.push(context_label(n));
    }
    let table =
        (text(model, OUTPUT_SOURCE) == SOURCE_TABLE).then(|| positive(&model[EFFECTIVE_OUTPUT]));
    if let Some(n) = positive(&config[f::MAX_OUTPUT_TOKENS]).or(table.flatten()) {
        parts.push(tf(
            "settings:meCore.cfg.cap.maxOutput",
            &[("value", &context_label(n))],
        ));
    }
    let vision = config["is_multimodal"].as_bool() == Some(true)
        || config["input_modalities"]
            .as_array()
            .is_some_and(|m| m.iter().any(|v| v == "image"));
    for (on, key) in [
        (
            config["supports_tools"].as_bool() == Some(true),
            "settings:meCore.cfg.cap.tools",
        ),
        (vision, "settings:meCore.cfg.cap.vision"),
        (
            config["has_thinking"].as_bool() == Some(true),
            "settings:meCore.cfg.cap.thinking",
        ),
    ] {
        if on {
            parts.push(t(key));
        }
    }
    parts.join(" · ")
}

/// 写一个整数配置项（`None` 是清掉），同时增删 `user_overrides` 里的这一项。
pub fn int_patch(model: &Value, field: &str, value: Option<u64>) -> Value {
    let mut overrides: Vec<String> = model[f::CONFIG][OVERRIDES]
        .as_array()
        .map(|all| {
            all.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    overrides.retain(|name| name != field);
    if value.is_some() {
        overrides.push(field.to_owned());
    }
    let mut config = Map::new();
    config.insert(field.into(), value.map_or(Value::Null, Value::from));
    let list = if overrides.is_empty() {
        Value::Null
    } else {
        json!(overrides)
    };
    config.insert(OVERRIDES.into(), list);
    json!({ f::CONFIG: config })
}

impl ModelPage {
    pub fn load(&mut self, host: &mut dyn Host) {
        self.error = None;
        match core::get(host, &core::model_path(&self.id)) {
            Ok(model) => self.model = model,
            Err(failure) => self.error = Some(failure.text()),
        }
    }

    fn path(&self) -> String {
        core::model_path(&self.id)
    }

    fn name(&self) -> String {
        Some(text(&self.model, f::DISPLAY_NAME))
            .filter(|n| !n.is_empty())
            .unwrap_or(&self.id)
            .to_owned()
    }

    pub fn key(&mut self, code: KeyCode, host: &mut dyn Host) -> Step {
        match ask_key(&mut self.ask, code) {
            Asked::Idle => {}
            Asked::Busy => return Step::default(),
            Asked::Confirmed(_) => return self.delete(host),
            Asked::Filled(values, then) => {
                let value = values
                    .first()
                    .map(|v| v.trim().to_owned())
                    .unwrap_or_default();
                return self.filled(host, &value, then);
            }
        }
        let line = LINES.get(self.cursor).copied();
        match (line, code) {
            (_, KeyCode::Esc) => return Step::go(Nav::Back),
            (_, KeyCode::F(5)) => return Step::go(Nav::Reload),
            (_, KeyCode::Up | KeyCode::Down) => {
                self.cursor = crate::sync_panels::step(self.cursor, LINES.len(), code);
            }
            (Some(Line::Name), KeyCode::Enter) => {
                let name = text(&self.model, f::DISPLAY_NAME).to_owned();
                self.ask = input(t("settings:meCore.form.name"), &name, Then::Name);
            }
            (Some(Line::Context), KeyCode::Enter) => {
                let now =
                    positive(&self.model[f::CONFIG][f::CONTEXT_WINDOW]).map(|n| n.to_string());
                let label = t("settings:meCore.attr.contextLabel");
                self.ask = input(label, now.as_deref().unwrap_or_default(), Then::Context);
            }
            (Some(Line::Output), KeyCode::Enter) => {
                let now =
                    positive(&self.model[f::CONFIG][f::MAX_OUTPUT_TOKENS]).map(|n| n.to_string());
                let label = t("settings:meCore.attr.maxOutputLabel");
                self.ask = input(label, now.as_deref().unwrap_or_default(), Then::Output);
            }
            (Some(Line::State), KeyCode::Char('t')) => {
                return Step::flash(test_model(host, &self.model))
            }
            (Some(Line::State), KeyCode::Enter | KeyCode::Char('e')) => {
                return toggle(host, &self.path(), &self.model);
            }
            (Some(Line::Delete), KeyCode::Enter) | (_, KeyCode::Char('x') | KeyCode::Delete) => {
                self.ask = confirm(t("settings:meCore.model.delete"), Then::Delete);
            }
            _ => {}
        }
        Step::default()
    }

    fn filled(&mut self, host: &mut dyn Host, value: &str, then: Then) -> Step {
        let patch = match then {
            // 清空显示名 = 回到按标识显示。
            Then::Name => {
                let name = Some(value)
                    .filter(|v| !v.is_empty())
                    .map_or(Value::Null, Value::from);
                json!({ f::DISPLAY_NAME: name })
            }
            Then::Context if value.is_empty() => return Step::default(),
            Then::Context => match parse_tokens(value, CONTEXT_RANGE) {
                Some(n) => int_patch(&self.model, f::CONTEXT_WINDOW, Some(n)),
                None => return Step::flash(t("settings:meCore.attr.contextPlaceholder")),
            },
            // 清空最大输出 = 删掉手填、回到默认。
            Then::Output if value.is_empty() => int_patch(&self.model, f::MAX_OUTPUT_TOKENS, None),
            Then::Output => match parse_tokens(value, OUTPUT_RANGE) {
                Some(n) => int_patch(&self.model, f::MAX_OUTPUT_TOKENS, Some(n)),
                None => return Step::flash(t("settings:meCore.attr.maxOutputPlaceholder")),
            },
            Then::Delete => return Step::default(),
        };
        match core::patch(host, &self.path(), patch) {
            Ok(_) => Step::then(Nav::Reload, t("settings:meCore.form.saved")),
            Err(failure) => Step::then(Nav::Reload, failure.text()),
        }
    }

    fn delete(&mut self, host: &mut dyn Host) -> Step {
        match core::delete(host, &self.path()) {
            Ok(()) => Step::then(
                Nav::Back,
                tf("tui:meModels.deleted", &[("name", &self.name())]),
            ),
            Err(failure) => Step::then(Nav::Reload, failure.text()),
        }
    }

    /// 最大输出那一行右侧：填了写值，没填按核心给的来源写默认（同 `outputDefaultOf`）。
    fn output_text(&self) -> String {
        let config = &self.model[f::CONFIG];
        if let Some(n) = positive(&config[f::MAX_OUTPUT_TOKENS]) {
            return context_label(n);
        }
        let source = text(&self.model, OUTPUT_SOURCE);
        let value = match source {
            SOURCE_TABLE => positive(&self.model[EFFECTIVE_OUTPUT]),
            SOURCE_CONTEXT_HALF => {
                Some(positive(&config[f::CONTEXT_WINDOW]).unwrap_or(ESTIMATED_CONTEXT) / 2)
            }
            _ => None,
        };
        match (source, value) {
            (SOURCE_UPSTREAM, _) => t("settings:meCore.attr.outputDefault.upstream_default"),
            (source, Some(n)) if !source.is_empty() => tf(
                &format!("settings:meCore.attr.outputDefault.{source}"),
                &[("value", &context_label(n))],
            ),
            _ => t("settings:meCore.attr.missing"),
        }
    }

    fn row(&self, line: Line) -> Row {
        let config = &self.model[f::CONFIG];
        let (label, value, tone) = match line {
            Line::Name => (t("settings:meCore.form.name"), self.name(), Tone::Strong),
            Line::Upstream => (
                t("settings:meCore.form.modelId"),
                text(config, f::PROVIDER_MODEL_NAME).to_owned(),
                Tone::Muted,
            ),
            Line::Context => {
                let shown = positive(&config[f::CONTEXT_WINDOW]).map(context_label);
                (
                    t("settings:meCore.attr.context"),
                    shown.unwrap_or_else(|| t("settings:meCore.attr.missing")),
                    Tone::Strong,
                )
            }
            Line::Output => (
                t("settings:meCore.attr.maxOutputLabel"),
                self.output_text(),
                Tone::Strong,
            ),
            Line::State => {
                let on = self.model[f::ENABLED].as_bool() != Some(false);
                let state = if on { st::OK } else { st::DISABLED };
                (t("tui:meModels.state"), status_label(state), tone_of(state))
            }
            Line::Delete => (
                t("settings:meCore.model.delete"),
                String::new(),
                Tone::Danger,
            ),
        };
        Row::item(label, value, tone)
    }

    pub fn view(&self, _g: &Glyphs) -> View {
        let rows: Vec<Row> = LINES.iter().map(|line| self.row(*line)).collect();
        let keys: &[(&str, &str)] = match LINES.get(self.cursor) {
            Some(Line::State) => &[
                ("T", "settings:meCore.provider.test"),
                ("E", "tui:syncPanels.hint.toggle"),
            ],
            Some(Line::Upstream) => &[],
            _ => &[("Enter", "tui:common.keys.select")],
        };
        View {
            title: self.name(),
            tabs: Vec::new(),
            banner: error_banner(&self.error),
            cursor: item_row(&rows, self.cursor),
            rows,
            empty: String::new(),
            footer: ask_footer(&self.ask).unwrap_or_default(),
            hints: ask_hints(&self.ask).unwrap_or_else(|| hints(keys)),
        }
    }
}
