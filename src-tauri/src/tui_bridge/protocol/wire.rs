//! 线上一行的收发：请求解析、应答 / 推送行的拼法、方法调用失败的错误对象，以及取参数的小工具。
//!
//! 协议常量（版本、方法名、事件名、错误码）留在 [`super`]，那份文件是公开文档的生成来源；
//! 这里的类型与函数由 [`super`] 原样再导出，调用方照旧从 `tui_bridge::protocol` 引用。

use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::codes;
use crate::commands::error::SerializableError;
use crate::tui_bridge::text;

#[derive(Debug, Deserialize)]
pub(in crate::tui_bridge) struct Request {
    #[serde(default)]
    pub id: u64,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

/// 一次方法调用的失败。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::tui_bridge) struct BridgeError {
    pub code: String,
    /// 按宿主界面语言渲染好的一句话（第三方客户端直接显示）。
    pub message: String,
    pub detail: Box<ErrorDetail>,
}

/// [`BridgeError`] 不常用的字段：装箱让错误 ≤128 字节，线上照旧平铺（[`reply_line`]）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(in crate::tui_bridge) struct ErrorDetail {
    /// 文案的语言键（完整键，如 `tui:bridge.notLoggedIn`），客户端按自己的语言渲染；
    /// 宿主命令照搬过来的错误没有键。见 `tui_bridge::text`。
    pub message_key: Option<String>,
    /// `message_key` 的插值参数（`{{name}}` → 值），线上是字符串表。
    pub params: Vec<(String, String)>,
    /// 登录冷却还剩多少秒（只有 `LOGIN_THROTTLED` 带），客户端据此倒计时，不从文案里抠数字。
    pub retry_after_seconds: Option<u64>,
    /// 并进 `error` 对象的其他字段（如版本协商失败时的两个版本号）；不覆盖 `code` / `message`。
    pub extra: Map<String, Value>,
}

impl BridgeError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_owned(),
            message: message.into(),
            detail: Box::default(),
        }
    }

    /// 只有登录限流用（账号簇）；StablEdge Me 不编账号簇。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn with_retry_after(mut self, seconds: u64) -> Self {
        self.detail.retry_after_seconds = Some(seconds);
        self
    }

    pub fn with_field(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.detail.extra.insert(key.to_owned(), value.into());
        self
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(codes::BAD_REQUEST, message)
    }
}

impl From<SerializableError> for BridgeError {
    fn from(error: SerializableError) -> Self {
        Self::new(&error.code, error.message)
    }
}

pub(in crate::tui_bridge) type BridgeResult = Result<Value, BridgeError>;

/// 错误对象里的语言键与参数（客户端 `tui/src/bridge.rs` 同名常量）。
const MESSAGE_KEY_FIELD: &str = "message_key";
const PARAMS_FIELD: &str = "params";

pub(in crate::tui_bridge) fn reply_line(id: u64, result: &BridgeResult) -> String {
    match result {
        Ok(value) => json!({ "id": id, "result": value }).to_string(),
        Err(error) => {
            let detail = &error.detail;
            let mut body = Value::Object(detail.extra.clone());
            body["code"] = Value::from(error.code.as_str());
            body["message"] = Value::from(error.message.as_str());
            if let Some(key) = &detail.message_key {
                body[MESSAGE_KEY_FIELD] = Value::from(key.as_str());
                let params: Map<String, Value> = detail
                    .params
                    .iter()
                    .map(|(name, value)| (name.clone(), Value::from(value.as_str())))
                    .collect();
                body[PARAMS_FIELD] = Value::Object(params);
            }
            if let Some(seconds) = detail.retry_after_seconds {
                body["retry_after_seconds"] = Value::from(seconds);
            }
            json!({ "id": id, "error": body }).to_string()
        }
    }
}

pub(in crate::tui_bridge) fn event_line(event: &str, data: Value) -> String {
    json!({ "event": event, "data": data }).to_string()
}

/// 取一个必填的非空字符串参数。
pub(in crate::tui_bridge) fn required_str<'a>(
    params: &'a Value,
    key: &str,
) -> Result<&'a str, BridgeError> {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            text::localized(
                codes::BAD_REQUEST,
                text::keys::MISSING_PARAM,
                &[("name", key)],
            )
        })
}

/// 取一个可选字符串参数；空串按没给处理。
pub(in crate::tui_bridge) fn optional_str<'a>(params: &'a Value, key: &str) -> Option<&'a str> {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}
