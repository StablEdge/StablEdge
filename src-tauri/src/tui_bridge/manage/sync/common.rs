//! 本族共用的小工具：签作用域令牌、取参数、破坏性操作的确认、应答形状。
//!
//! 只依赖骨架 `manage/mod.rs` 的 [`unsupported`](super::super::unsupported)，其余不借用 t1c 的辅助函数，
//! 合并顺序不影响这里。

#[cfg(any(not(feature = "me"), test))]
use std::collections::BTreeMap;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};

use crate::commands::error::SerializableError;
use crate::state::{AccountScopeToken, AppState};
use crate::tui_bridge::mobile::keys::BUSY;
use crate::tui_bridge::mode::keys::BAD_PARAM;
use crate::tui_bridge::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED;
use crate::tui_bridge::protocol::{codes, BridgeError};
use crate::tui_bridge::text::localized;

/// 参数名与应答字段名。
pub(super) mod names {
    /// 参数整个就是一份 DTO 时，解析失败报的名字。
    pub const PARAMS: &str = "params";
    // 以下四个和末尾三个只有 `issue_sync.*`（团队同步，Me 档不编）用。
    #[cfg(not(feature = "me"))]
    pub const PLATFORM: &str = "platform";
    #[cfg(not(feature = "me"))]
    pub const FIELDS: &str = "fields";
    #[cfg(not(feature = "me"))]
    pub const TARGET: &str = "target";
    #[cfg(not(feature = "me"))]
    pub const OPTIONS: &str = "options";
    pub const ID: &str = "id";
    pub const SOURCE: &str = "source";
    /// 只有 `ext_source.*`（外部任务来源，Me 档不编）用。
    #[cfg(not(feature = "me"))]
    pub const ENABLED: &str = "enabled";
    pub const CONFIRM: &str = "confirm";
    pub const GROUP_ID: &str = "group_id";
    pub const GROUP: &str = "group";
    pub const NAME: &str = "name";
    pub const NAMES: &str = "names";
    pub const THREAD_ID: &str = "thread_id";
    pub const INCLUDE_INACTIVE: &str = "include_inactive";
    pub const PAUSED: &str = "paused";
    pub const UNREAD_ONLY: &str = "unread_only";
    pub const LIMIT: &str = "limit";
    pub const BEFORE: &str = "before";
    pub const RUN_IDS: &str = "run_ids";
    pub const ITEMS: &str = "items";
    pub const COUNT: &str = "count";
    /// `issue_sync.platforms` 条目追加的字段（[`super::binding_options`]）。
    #[cfg(not(feature = "me"))]
    pub const OPTION_KEYS: &str = "option_keys";
    #[cfg(not(feature = "me"))]
    pub const TYPED_OPTION: &str = "typed_option";
    #[cfg(not(feature = "me"))]
    pub const TOKEN_OPTIONS: &str = "token_options";
}

/// 本族的文案键（`src/i18n/locales/<lang>/tui.json`）。
pub(super) mod text_keys {
    /// 确认类复用 t1c 的键（§74 同码）。
    pub const CONFIRM_REQUIRED: &str = "tui:bridge.manage.confirmRequired";
    /// `secret_env.group.move` 给的 `group_id` 不存在。
    pub const GROUP_NOT_FOUND: &str = "tui:secret.group.notFound";
}

/// 签当前账号的作用域令牌；账号正在切换时签不出，回 `TUI_BRIDGE_NOT_READY`。
pub(super) fn scope_token(state: &AppState) -> Result<AccountScopeToken, BridgeError> {
    state
        .issue_account_scope_token()
        .ok_or_else(|| localized(codes::NOT_READY, BUSY, &[]))
}

/// 服务层错误原样透传（code 和 message 不变）。
pub(super) fn host_error(error: SerializableError) -> BridgeError {
    BridgeError::from(error)
}

/// 参数不合法（带参数名；不回显参数值，凭据字段也走这里）。
pub(super) fn bad_param(name: &str) -> BridgeError {
    localized(codes::BAD_REQUEST, BAD_PARAM, &[("name", name)])
}

/// 必填的布尔参数。
pub(super) fn required_bool(params: &Value, name: &str) -> Result<bool, BridgeError> {
    params
        .get(name)
        .and_then(Value::as_bool)
        .ok_or_else(|| bad_param(name))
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

/// 可选的「字符串 → 字符串」表；值不是字符串算参数错。
#[cfg(any(not(feature = "me"), test))]
pub(super) fn string_map(
    params: &Value,
    name: &str,
) -> Result<Option<BTreeMap<String, String>>, BridgeError> {
    match params.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => parse(value, name).map(Some),
    }
}

/// 字符串数组；没给按空数组。
pub(super) fn string_list(params: &Value, name: &str) -> Result<Vec<String>, BridgeError> {
    match params.get(name) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(value) => parse(value, name),
    }
}

/// 把一段 JSON 解成服务层的 DTO；失败只报参数名。
pub(super) fn parse<T: DeserializeOwned>(value: &Value, name: &str) -> Result<T, BridgeError> {
    T::deserialize(value).map_err(|_| bad_param(name))
}

/// 破坏性操作要 `confirm: true`，否则回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，什么都不做。
pub(super) fn require_confirm(params: &Value) -> Result<(), BridgeError> {
    if params.get(names::CONFIRM).and_then(Value::as_bool) == Some(true) {
        return Ok(());
    }
    Err(localized(
        MANAGE_CONFIRM_REQUIRED,
        text_keys::CONFIRM_REQUIRED,
        &[],
    ))
}

/// 服务层结果转 JSON（序列化不会失败的 DTO；万一失败当没有数据）。
pub(super) fn to_json<T: Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap_or_default()
}

/// 列表应答：`{items: [..]}`。
pub(super) fn items<T: Serialize>(list: &[T]) -> Value {
    json!({ names::ITEMS: to_json(&list) })
}

/// 计数应答：`{count}`。
pub(super) fn count(value: u32) -> Value {
    json!({ names::COUNT: value })
}

/// 没有数据的成功应答：`{}`。
pub(super) fn done() -> Value {
    json!({})
}
