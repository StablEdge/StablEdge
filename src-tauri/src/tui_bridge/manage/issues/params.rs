//! 本族共用的小工具：签作用域令牌、取参数、应答形状。确认、参数错、错误透传复用骨架
//! `manage/mod.rs` 的同名函数（码与文案键同 §74）。

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};

use crate::state::{AccountScopeToken, AppState};
use crate::tui_bridge::manage::{bad_param, scope_token};
use crate::tui_bridge::protocol::BridgeError;

pub(super) use crate::tui_bridge::manage::{host_error, require_confirm, required_bool, to_json};

/// 参数名与应答字段名。
pub(super) mod names {
    pub const ID: &str = "id";
    pub const ISSUE_ID: &str = "issue_id";
    pub const OPEN_ONLY: &str = "open_only";
    pub const INPUT: &str = "input";
    pub const TEXT: &str = "text";
    pub const ACCEPT: &str = "accept";
    pub const REASON: &str = "reason";
    pub const APPROVE: &str = "approve";
    pub const IS_PRIVATE: &str = "is_private";
    pub const EFFECT_ID: &str = "effect_id";
    pub const BODY: &str = "body";
    pub const MASTER_THREAD_ID: &str = "master_thread_id";
    pub const STATUS: &str = "status";
    pub const ITEMS: &str = "items";
    pub const USER_UUID: &str = "user_uuid";
    pub const EXPIRES_AT: &str = "expires_at";
    /// 参数整个就是一份 DTO 时，解析失败报的名字。
    pub const PARAMS: &str = "params";
}

/// 签当前账号的作用域令牌；账号正在切换时签不出，回 `TUI_BRIDGE_NOT_READY`。
pub(super) fn token(state: &AppState) -> Result<AccountScopeToken, BridgeError> {
    scope_token(state)
}

/// 必填的非空字符串（去掉首尾空白）。
pub(super) fn required(params: &Value, name: &str) -> Result<String, BridgeError> {
    crate::tui_bridge::protocol::required_str(params, name).map(str::to_owned)
}

/// 可选的非空字符串（去掉首尾空白；空串按没给）。
pub(super) fn optional(params: &Value, name: &str) -> Option<String> {
    crate::tui_bridge::protocol::optional_str(params, name).map(str::to_owned)
}

/// 正文类字符串：原样保留（不去空白），没给按空串；给了别的类型算参数错。
pub(super) fn text(params: &Value, name: &str) -> Result<String, BridgeError> {
    match params.get(name) {
        None | Some(Value::Null) => Ok(String::new()),
        Some(value) => value
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| bad_param(name)),
    }
}

/// 可选的布尔参数：没给按 `false`，给了别的类型算参数错。
pub(super) fn optional_bool(params: &Value, name: &str) -> Result<bool, BridgeError> {
    match params.get(name) {
        None | Some(Value::Null) => Ok(false),
        Some(value) => value.as_bool().ok_or_else(|| bad_param(name)),
    }
}

/// 可选的整数参数。
pub(super) fn optional_i64(params: &Value, name: &str) -> Result<Option<i64>, BridgeError> {
    match params.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value.as_i64().map(Some).ok_or_else(|| bad_param(name)),
    }
}

/// 把一段 JSON 解成服务层的 DTO；失败只报参数名。
pub(super) fn parse<T: DeserializeOwned>(value: &Value, name: &str) -> Result<T, BridgeError> {
    T::deserialize(value).map_err(|_| bad_param(name))
}

/// 必填的 DTO 参数。
pub(super) fn required_dto<T: DeserializeOwned>(
    params: &Value,
    name: &str,
) -> Result<T, BridgeError> {
    let value = params.get(name).ok_or_else(|| bad_param(name))?;
    parse(value, name)
}

/// 列表应答：`{items: [..]}`。
pub(super) fn items<T: Serialize>(list: &[T]) -> Value {
    json!({ names::ITEMS: to_json(&list) })
}
