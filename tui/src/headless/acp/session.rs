//! 本进程登记的会话（`sessionId` 就是 `thread_id`）、配置项（模式 / 模型 / 思考强度）和会话列表的翻页。
//! 配置项的选项来自 `models.list` 和 [`crate::headless::MODES`]；改模式、思考强度只记在这里，下一轮
//! `turn.send` 带上；改模型走 `thread.model.set`（对齐稿 v1.1 §3）。

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::rpc::RpcError;
use super::schema::{
    ConfigOption, ListSessionsResponse, SelectOption, SessionInfo, SessionMode, SessionModeState,
};
use crate::headless::threads::normalize;
use crate::headless::turn::TurnResult;
use crate::headless::{DEFAULT_MODE, MODES};
use crate::i18n::t;
use crate::mode::Mode;

/// 配置项 id 和类别（类别是规范的取值）。
pub mod config {
    pub const MODE: &str = "mode";
    pub const MODEL: &str = "model";
    pub const EFFORT: &str = "effort";
    pub const CATEGORY_MODE: &str = "mode";
    pub const CATEGORY_MODEL: &str = "model";
    pub const CATEGORY_EFFORT: &str = "thought_level";
    pub const SELECT: &str = "select";
}

/// `models.list` / `threads.list` / `workspaces.list` 里用到的字段。
mod fields {
    pub const ITEMS: &str = "items";
    pub const KEY: &str = "key";
    pub const DISPLAY_NAME: &str = "display_name";
    pub const DESCRIPTION: &str = "description";
    pub const EFFORTS: &str = "thinking_efforts";
    pub const ID: &str = "id";
    pub const IS_DEFAULT: &str = "is_default";
    pub const CURRENT: &str = "current";
    pub const CURRENT_EFFORT: &str = "current_effort";
    pub const TITLE: &str = "title";
    pub const UPDATED_AT: &str = "updated_at";
    pub const WORKSPACE_UUID: &str = "workspace_uuid";
    pub const UUID: &str = "uuid";
    pub const PATH: &str = "path";
    pub const KIND: &str = "kind";
}

/// 只有本机目录的项目有 `cwd`。
const KIND_LOCAL: &str = "local";
/// `session/list` 一页几条；向宿主一次最多要几条（`threads.list` 没有偏移，按条数取再切）。
pub const LIST_PAGE: usize = 50;
pub const LIST_FETCH_MAX: usize = 1000;

/// 正在跑的一轮。
#[derive(Debug)]
pub struct Turn {
    /// `session/prompt` 的请求 id，结束时按它回 stopReason。
    pub request_id: Value,
    pub stream_id: String,
    pub result: TurnResult,
    /// 已经发过 `tool_call` 的调用（被拦下的调用可能只有结果，要补发 `tool_call`）。
    pub announced: HashSet<String>,
    /// IDE 取消过（`session/cancel`、`$/cancel_request`）：结束时回 `cancelled`。
    pub cancelled: bool,
    /// 这一轮图片的临时目录，结束时删。
    pub scratch: Option<PathBuf>,
}

#[derive(Debug, Default)]
pub struct Session {
    pub mode: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub turn: Option<Turn>,
    /// MCP 偏离说明发过了（每个会话一次）。
    pub mcp_noticed: bool,
}

impl Session {
    /// `mode` 是对话记下的模式（没记过或不在 [`MODES`] 里按缺省）；模型和强度取 `models.list` 的当前值。
    pub fn new(mode: Option<&str>, models: &Value) -> Self {
        let mode = mode
            .filter(|mode| MODES.contains(mode))
            .unwrap_or(DEFAULT_MODE);
        Self {
            mode: mode.to_owned(),
            model: str_field(models, fields::CURRENT),
            effort: str_field(models, fields::CURRENT_EFFORT),
            ..Self::default()
        }
    }

    pub fn modes(&self) -> SessionModeState {
        let available_modes = MODES
            .iter()
            .map(|wire| {
                let (name, description) = mode_text(wire);
                SessionMode {
                    id: (*wire).to_owned(),
                    name,
                    description,
                }
            })
            .collect();
        SessionModeState {
            current_mode_id: self.mode.clone(),
            available_modes,
        }
    }

    /// 完整的配置项（规范要求每次都给全）。目录里没有模型时不给模型项；当前模型没有强度档时不给强度项。
    pub fn config_options(&self, catalog: &Value) -> Vec<ConfigOption> {
        let mode_options = MODES
            .iter()
            .map(|wire| {
                let (name, description) = mode_text(wire);
                SelectOption {
                    value: (*wire).to_owned(),
                    name,
                    description,
                }
            })
            .collect();
        let mut options = vec![select(
            config::MODE,
            "tui:acp.config.mode",
            config::CATEGORY_MODE,
            self.mode.clone(),
            mode_options,
        )];
        let models = model_items(catalog);
        let Some(model) = self.current_model(catalog) else {
            return options;
        };
        let model_options = models
            .iter()
            .filter_map(|item| {
                Some(SelectOption {
                    value: str_field(item, fields::KEY)?,
                    name: str_field(item, fields::DISPLAY_NAME)
                        .or_else(|| str_field(item, fields::KEY))?,
                    description: str_field(item, fields::DESCRIPTION),
                })
            })
            .collect();
        options.push(select(
            config::MODEL,
            "tui:acp.config.model",
            config::CATEGORY_MODEL,
            model.clone(),
            model_options,
        ));
        let efforts = efforts_of(catalog, &model);
        if let Some(effort) = self.current_effort(catalog, &model) {
            let effort_options = efforts
                .iter()
                .filter_map(|item| {
                    Some(SelectOption {
                        value: str_field(item, fields::ID)?,
                        name: str_field(item, fields::DISPLAY_NAME)
                            .or_else(|| str_field(item, fields::ID))?,
                        description: None,
                    })
                })
                .collect();
            options.push(select(
                config::EFFORT,
                "tui:acp.config.effort",
                config::CATEGORY_EFFORT,
                effort,
                effort_options,
            ));
        }
        options
    }

    /// 记住的模型；没记过用目录里第一个（同 `turn.send` 不给 `model` 时宿主的选法）。
    pub fn current_model(&self, catalog: &Value) -> Option<String> {
        let keys: Vec<String> = model_items(catalog)
            .iter()
            .filter_map(|item| str_field(item, fields::KEY))
            .collect();
        self.model
            .clone()
            .filter(|model| keys.contains(model))
            .or_else(|| keys.first().cloned())
    }

    fn current_effort(&self, catalog: &Value, model: &str) -> Option<String> {
        let efforts = efforts_of(catalog, model);
        let ids: Vec<String> = efforts
            .iter()
            .filter_map(|item| str_field(item, fields::ID))
            .collect();
        let default = efforts
            .iter()
            .find(|item| item[fields::IS_DEFAULT].as_bool() == Some(true))
            .and_then(|item| str_field(item, fields::ID));
        self.effort
            .clone()
            .filter(|effort| ids.contains(effort))
            .or(default)
            .or_else(|| ids.first().cloned())
    }
}

/// `session/set_config_option` 要改哪一项。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Change {
    Mode(String),
    Model(String),
    Effort(String),
}

/// 校验 `configId` 和 `value`（我方都是 select 类，`value` 必须是选项之一）。
pub fn parse_change(
    session: &Session,
    catalog: &Value,
    config_id: &str,
    value: &Value,
) -> Result<Change, RpcError> {
    let invalid = || RpcError::invalid_params(t!("tui:acp.badConfigValue", id = config_id));
    let value = value.as_str().ok_or_else(invalid)?.to_owned();
    match config_id {
        config::MODE if MODES.contains(&value.as_str()) => Ok(Change::Mode(value)),
        config::MODEL
            if model_items(catalog)
                .iter()
                .any(|item| str_field(item, fields::KEY).as_deref() == Some(value.as_str())) =>
        {
            Ok(Change::Model(value))
        }
        config::EFFORT => {
            let model = session.current_model(catalog).unwrap_or_default();
            let known = efforts_of(catalog, &model)
                .iter()
                .any(|item| str_field(item, fields::ID).as_deref() == Some(value.as_str()));
            if known {
                Ok(Change::Effort(value))
            } else {
                Err(invalid())
            }
        }
        config::MODE | config::MODEL => Err(invalid()),
        _ => Err(RpcError::invalid_params(t!(
            "tui:acp.unknownConfig",
            id = config_id
        ))),
    }
}

/// `session/list` 的游标：我方的偏移，写成十进制串；不是这个格式回 -32602。
pub fn parse_cursor(cursor: Option<&str>) -> Result<usize, RpcError> {
    match cursor {
        None => Ok(0),
        Some(text) => text
            .parse::<usize>()
            .map_err(|_| RpcError::invalid_params(t("tui:acp.badCursor"))),
    }
}

/// `threads.list` + `workspaces.list` → 一页 `SessionInfo`。没有本机项目目录的对话不列（ACP 要求有 `cwd`）；
/// 给了 `cwd` 只列这个目录的。
pub fn list_page(
    threads: &Value,
    workspaces: &Value,
    cwd: Option<&str>,
    offset: usize,
) -> ListSessionsResponse {
    let want = cwd.map(|dir| normalize(Path::new(dir)));
    let rows: Vec<SessionInfo> = threads
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter_map(|row| {
            let uuid = str_field(row, fields::WORKSPACE_UUID)?;
            let dir = workspace_dir(workspaces, &uuid)?;
            if want
                .as_ref()
                .is_some_and(|want| *want != normalize(Path::new(&dir)))
            {
                return None;
            }
            Some(SessionInfo {
                session_id: str_field(row, fields::ID)?,
                cwd: dir,
                title: str_field(row, fields::TITLE),
                updated_at: row[fields::UPDATED_AT].as_i64().and_then(iso_time),
            })
        })
        .collect();
    let end = offset.saturating_add(LIST_PAGE).min(rows.len());
    let sessions = rows.get(offset..end).map(<[_]>::to_vec).unwrap_or_default();
    let next_cursor = (end < rows.len()).then(|| end.to_string());
    ListSessionsResponse {
        sessions,
        next_cursor,
    }
}

fn workspace_dir(workspaces: &Value, uuid: &str) -> Option<String> {
    workspaces.as_array()?.iter().find_map(|item| {
        let local = item[fields::KIND].as_str() == Some(KIND_LOCAL);
        (local && item[fields::UUID].as_str() == Some(uuid))
            .then(|| str_field(item, fields::PATH))
            .flatten()
    })
}

/// Unix 毫秒 → ISO 8601（UTC）。
pub fn iso_time(millis: i64) -> Option<String> {
    chrono::DateTime::from_timestamp_millis(millis)
        .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

fn mode_text(wire: &str) -> (String, Option<String>) {
    match Mode::from_wire(wire) {
        Some(mode) => (
            mode.label(),
            Some(mode.desc()).filter(|desc| !desc.is_empty()),
        ),
        None => (wire.to_owned(), None),
    }
}

fn select(
    id: &str,
    name_key: &str,
    category: &str,
    current_value: String,
    options: Vec<SelectOption>,
) -> ConfigOption {
    ConfigOption {
        id: id.to_owned(),
        name: t(name_key),
        category: category.to_owned(),
        kind: config::SELECT.to_owned(),
        current_value,
        options,
    }
}

fn model_items(catalog: &Value) -> &[Value] {
    catalog[fields::ITEMS]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn efforts_of<'a>(catalog: &'a Value, model: &str) -> &'a [Value] {
    model_items(catalog)
        .iter()
        .find(|item| item[fields::KEY].as_str() == Some(model))
        .and_then(|item| item[fields::EFFORTS].as_array())
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn str_field(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
