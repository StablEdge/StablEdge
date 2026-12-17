//! 密钥类提问卡在终端里填（plan-c-t1b §3.3）：宿主列了 `question.secret_input` 时，凭据、密钥、
//! 删除密钥、两类授权、插件接入这 6 类卡不再代答拒绝，改成卡片上的掩码表单 / 确认按钮，值经
//! `question.secret_submit` 只交给宿主写进本机保管处，不进对话、不进模型。
//!
//! 这里是卡片状态和纯函数（请求怎么拼、错误怎么处理）；按键与提交在 [`route`]、[`submit`]，画在
//! `ui::cards::secret_card`。
//!
//! 防泄漏：输入框的值放 `Zeroizing`（预留容量，少扩容留下的旧副本），卡片丢弃（提交、取消、断线
//! 时 `prompts.clear()`、换账号）即清零；不进输入历史、不进排队消息和草稿，↑↓ 只在栏位间移动。
//! 请求要先拼成 `serde_json::Value` 再写出，这两份副本清不了（已知限制，同宿主 client_secret.set）。

mod route;
mod submit;

use serde_json::{json, Map, Value};
use zeroize::Zeroizing;

use crate::msg::RemoteError;
use crate::protocol::account::{actions, codes, fields};

/// 输入框预留的容量：值一般不超过它，追加字符时不扩容，免得旧缓冲里留下明文。
const VALUE_CAPACITY: usize = 256;
/// 凭据卡两栏的名字（与宿主 `secret_cards_exec` 的字段、`params.field` 同值）。
const USERNAME: &str = "username";
const PASSWORD: &str = "password";
/// 密钥卡的组名栏（明文，可改）。
const GROUP: &str = "group";
/// 摘要里列名字的分隔（变量名是 ASCII，不随语言变）。
pub const NAME_SEPARATOR: &str = ", ";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Credential,
    SecretEnv,
    Delete,
    TokenGrant,
    RemoteGrant,
    PluginActivation,
}

/// `input_kind` → 种类（与宿主 `secret_card_kind::input_kinds` 同值）。
const KINDS: [(&str, Kind); 6] = [
    ("credential", Kind::Credential),
    ("secret_env", Kind::SecretEnv),
    ("secret_env_delete", Kind::Delete),
    ("secret_env_token_grant", Kind::TokenGrant),
    ("secret_env_remote_grant", Kind::RemoteGrant),
    ("plugin_activation", Kind::PluginActivation),
];

impl Kind {
    pub fn parse(input_kind: &str) -> Option<Self> {
        KINDS
            .iter()
            .find(|(k, _)| *k == input_kind)
            .map(|(_, kind)| *kind)
    }

    /// 除拒绝外唯一的动作。
    pub fn action(self) -> &'static str {
        match self {
            Self::Credential | Self::SecretEnv => actions::SAVE,
            Self::Delete => actions::DELETE,
            Self::TokenGrant | Self::RemoteGrant | Self::PluginActivation => actions::ALLOW,
        }
    }

    /// 主按钮的文案键。
    pub fn button_key(self) -> &'static str {
        match self {
            Self::Credential | Self::SecretEnv => "tui:secret.save",
            Self::Delete => "tui:secret.deleteConfirm",
            _ => "tui:secret.allow",
        }
    }
}

/// 一个输入框。
pub struct Input {
    /// 线上名：凭据卡是 `username` / `password`，密钥卡是变量名或 `group`。
    pub name: String,
    pub value: Zeroizing<String>,
    pub masked: bool,
    /// 已有同名变量，保存会覆盖。
    pub overwrite: bool,
}

impl Input {
    fn new(name: &str, masked: bool) -> Self {
        Self {
            name: name.to_owned(),
            value: Zeroizing::new(String::with_capacity(VALUE_CAPACITY)),
            masked,
            overwrite: false,
        }
    }

    pub fn is_group(&self) -> bool {
        !self.masked && self.name == GROUP
    }

    /// 这一栏显示的名字。
    pub fn label(&self) -> String {
        match self.name.as_str() {
            USERNAME if !self.masked => t!("tui:secret.credential.username"),
            PASSWORD if self.masked => t!("tui:secret.credential.password"),
            GROUP if !self.masked => t!("tui:secret.env.group"),
            name => name.to_owned(),
        }
    }
}

pub struct SecretCard {
    pub question_id: String,
    pub sub_id: String,
    pub kind: Kind,
    /// 题面（不含任何值）：`question`、`domain`、`names`、`host`、`plugin_name`…
    pub spec: Value,
    pub inputs: Vec<Input>,
    /// 光标在第几栏；等于 `inputs.len()` 时在按钮行。
    pub focus: usize,
    /// 按钮行选中哪个：0 主动作，1 拒绝。
    pub choice: usize,
    /// 掩码框显示明文（Ctrl+R，同图形版的显示切换）。
    pub reveal: bool,
    /// 卡上的一行红字（校验没过、写入失败）。
    pub error: Option<String>,
    /// 同一次提问里其余题已经答好、等这些密钥卡都了结再交的那份作答（见 `route::defer_question`）。
    pub deferred: Option<Box<crate::hitl::Question>>,
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 题面里的名字列表（`names` / `existing`）。
pub fn names(spec: &Value, key: &str) -> Vec<String> {
    spec.get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

impl SecretCard {
    /// 这道题终端能处理就建卡；不是这 6 类返回 `None`。
    pub fn new(question_id: &str, spec: &Value) -> Option<Self> {
        let kind = Kind::parse(crate::prompts::input_kind(spec))?;
        let mut inputs = Vec::new();
        match kind {
            Kind::Credential => {
                inputs.push(Input::new(USERNAME, false));
                inputs.push(Input::new(PASSWORD, true));
            }
            Kind::SecretEnv => {
                let existing = names(spec, "existing");
                for name in names(spec, "names") {
                    let mut input = Input::new(&name, true);
                    input.overwrite = existing.contains(&name);
                    inputs.push(input);
                }
                let mut group = Input::new(GROUP, false);
                group.value.push_str(text(spec, GROUP));
                inputs.push(group);
            }
            _ => {}
        }
        Some(Self {
            question_id: question_id.to_owned(),
            sub_id: text(spec, "id").to_owned(),
            kind,
            spec: spec.clone(),
            inputs,
            focus: 0,
            choice: 0,
            reveal: false,
            error: None,
            deferred: None,
        })
    }

    pub fn on_buttons(&self) -> bool {
        self.focus >= self.inputs.len()
    }

    /// 组名栏（只有密钥卡有）。
    pub fn group(&self) -> Option<&str> {
        self.inputs
            .iter()
            .find(|i| i.is_group())
            .map(|i| i.value.trim())
    }

    /// 提交前本地查一遍：必填栏空着就指过去（组名可以空）。
    pub fn missing(&self) -> Option<usize> {
        self.inputs
            .iter()
            .position(|i| !i.is_group() && i.value.trim().is_empty())
    }

    /// 光标挪到线上名为 `field` 的那一栏（宿主 `FIELDS_INVALID` 指出的）；找不到就停在按钮行。
    pub fn focus_field(&mut self, field: &str) {
        self.focus = self
            .inputs
            .iter()
            .position(|i| i.name == field)
            .unwrap_or(self.inputs.len());
    }

    /// `question.secret_submit` 的参数。只有 `save` 带值。
    pub fn params(&self, action: &str) -> Value {
        let mut params = json!({
            "question_id": self.question_id, "sub_id": self.sub_id, "action": action,
        });
        if action == actions::CHECK_GROUP {
            params[GROUP] = Value::from(self.group().unwrap_or_default());
        }
        if action != actions::SAVE {
            return params;
        }
        match self.kind {
            Kind::Credential => {
                for input in &self.inputs {
                    let value = if input.masked {
                        input.value.as_str()
                    } else {
                        input.value.trim()
                    };
                    params[input.name.as_str()] = Value::from(value);
                }
            }
            Kind::SecretEnv => {
                let mut values = Map::new();
                for input in self.inputs.iter().filter(|i| !i.is_group()) {
                    values.insert(input.name.clone(), Value::from(input.value.as_str()));
                }
                params["values"] = Value::Object(values);
                params[GROUP] = Value::from(self.group().unwrap_or_default());
            }
            _ => {}
        }
        params
    }

    /// 了结后对话流里那一行（不含任何值，只有名字 / 域名 / 主机）。
    pub fn summary(&self, action: &str) -> String {
        if action == actions::DECLINE {
            return t!("tui:secret.declinedNote");
        }
        let listed = names(&self.spec, "names");
        let joined = listed.join(NAME_SEPARATOR);
        match self.kind {
            Kind::Credential => {
                t!(
                    "tui:secret.saved",
                    count = 1,
                    names = text(&self.spec, "domain")
                )
            }
            Kind::SecretEnv => t!("tui:secret.saved", count = listed.len(), names = joined),
            Kind::Delete => t!("tui:secret.deleted", names = joined),
            Kind::PluginActivation => {
                t!(
                    "tui:secret.allowed",
                    names = text(&self.spec, "plugin_name")
                )
            }
            Kind::TokenGrant | Kind::RemoteGrant => t!("tui:secret.allowed", names = joined),
        }
    }
}

/// 提交失败后卡片怎么办（纯函数，好单测）。
#[derive(Debug, PartialEq, Eq)]
pub enum Failure {
    /// 宿主那边已经没有这张卡：提示后收起。
    Close(String),
    /// 换过账号：提示后自动改成拒绝。
    Decline(String),
    /// 某一栏不对：光标指过去，卡留着改。
    Field { field: String, text: String },
    /// 其他（写入失败、组满了、连不上）：红字提示，卡留着可以再试。
    Stay(String),
}

pub fn failure(error: &RemoteError) -> Failure {
    let text = error.to_string();
    match error.code.as_str() {
        codes::SECRET_QUESTION_NOT_FOUND => Failure::Close(text),
        codes::SECRET_SCOPE_CHANGED => Failure::Decline(text),
        codes::SECRET_FIELDS_INVALID => Failure::Field {
            field: error.extra[fields::FIELD]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            text,
        },
        _ => Failure::Stay(text),
    }
}

/// `check_group` 的应答：放得下为 `None`，放不下给提示。
pub fn group_problem(reply: &Value, group: &str) -> Option<String> {
    if reply.get("fits").and_then(Value::as_bool) != Some(false) {
        return None;
    }
    let count = reply
        .get("members_after")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let max = reply.get("max").and_then(Value::as_u64).unwrap_or(0);
    Some(t!(
        "tui:secret.groupFull",
        group = group,
        count = count,
        max = max
    ))
}

#[cfg(test)]
#[path = "secret_cards_tests.rs"]
mod tests;
