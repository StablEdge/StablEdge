//! 记忆、本对话记忆、项目规则、沙箱联网（支8b）的桥方法，常量在 `protocol_memory.rs`。
//!
//! 只做参数解析与包装：本体是 `memory_core` / `rules_core` / `sandbox_network_core`，图形版命令也调同一批函数，
//! 两边校验、错误码、事件一致；服务层错误原样透传。写操作照能力管理面：签当前账号的作用域令牌再拿写锁
//! （`manage::write_guard`），破坏性操作要 `confirm: true`（`manage::require_confirm`）。沙箱联网是本机级设置，
//! 同图形版不拿账号写锁。发起方一律记 `terminal`。
//!
//! 推送：宿主的 `thread_memory_changed`（Agent、图形版面板、终端写入都会发）转成同名广播；`settings_changed`
//! 由 core 写后调 `settings_core::notify::changed`（支8a）发给图形版和终端。日志不记记忆正文与规则全文。

mod memory;
mod rules;
mod sandbox_network;
mod thread_memory;

use serde_json::{json, Value};

use super::manage::bad_param;
use super::protocol::{codes, BridgeError, BridgeResult};
use super::protocol_memory::{events, methods, CAPABILITIES};
use super::{broadcast, host_feed};
use crate::host::context::HostContext;
use crate::ipc::constants::events::THREAD_MEMORY_CHANGED;
use crate::state::AppState;

/// 本模块分派的方法（逐条列，不按前缀认，免得和别的族抢名字）。
const METHODS: [&str; 12] = [
    methods::MEMORY_LIST,
    methods::MEMORY_CREATE,
    methods::MEMORY_UPDATE,
    methods::MEMORY_DELETE,
    methods::THREAD_MEMORY_LIST,
    methods::THREAD_MEMORY_UPDATE,
    methods::THREAD_MEMORY_DELETE,
    methods::PROJECT_RULES_LIST,
    methods::PROJECT_RULES_READ,
    methods::PROJECT_RULES_WRITE,
    methods::SANDBOX_NETWORK_STATUS,
    methods::SANDBOX_NETWORK_CONFIGURE,
];

/// 宿主上下文没注册时的原文（理论上只在启动早期）。
const HOST_NOT_READY: &str = "host context is not ready";

/// 这个方法归不归这里分派（`routes.rs` 链尾问）。
pub(super) fn handles(method: &str) -> bool {
    METHODS.contains(&method)
}

/// 本模块报给 `hello.host.capabilities` 的能力串。
pub(super) fn capabilities() -> [&'static str; 3] {
    CAPABILITIES
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::MEMORY_LIST => memory::list(params).await,
        methods::MEMORY_CREATE => memory::create(params).await,
        methods::MEMORY_UPDATE => memory::update(params).await,
        methods::MEMORY_DELETE => memory::delete(params).await,
        methods::THREAD_MEMORY_LIST => thread_memory::list(params).await,
        methods::THREAD_MEMORY_UPDATE => thread_memory::update(params).await,
        methods::THREAD_MEMORY_DELETE => thread_memory::delete(params).await,
        methods::PROJECT_RULES_LIST => rules::list(params).await,
        methods::PROJECT_RULES_READ => rules::read(params).await,
        methods::PROJECT_RULES_WRITE => rules::write(params).await,
        methods::SANDBOX_NETWORK_STATUS => sandbox_network::status().await,
        _ => sandbox_network::configure(params).await,
    }
}

/// 进程级宿主上下文。
fn host() -> Result<&'static HostContext, BridgeError> {
    crate::host::context().map_err(|_| BridgeError::new(codes::NOT_READY, HOST_NOT_READY))
}

/// 宿主的 `AppState`（拿写锁用）；还没就绪时回 `TUI_BRIDGE_NOT_READY`。
fn ready(ctx: &'static HostContext) -> Result<&'static AppState, BridgeError> {
    ctx.try_state()
        .ok_or_else(|| BridgeError::new(codes::NOT_READY, HOST_NOT_READY))
}

/// 必填的原样字符串（不去首尾空白，可以是空串）：记忆正文、规则全文用。
fn raw_str<'a>(params: &'a Value, name: &str) -> Result<&'a str, BridgeError> {
    params
        .get(name)
        .and_then(Value::as_str)
        .ok_or_else(|| bad_param(name))
}

/// 必填的整数（修订号）。
fn required_i64(params: &Value, name: &str) -> Result<i64, BridgeError> {
    params
        .get(name)
        .and_then(Value::as_i64)
        .ok_or_else(|| bad_param(name))
}

/// 可选的 `u32`（分页）；不给为 0，给了但不是非负整数、超出范围算参数错。
fn optional_u32(params: &Value, name: &str) -> Result<u32, BridgeError> {
    match params.get(name) {
        None | Some(Value::Null) => Ok(0),
        Some(value) => value
            .as_u64()
            .and_then(|raw| u32::try_from(raw).ok())
            .ok_or_else(|| bad_param(name)),
    }
}

/// 可选的枚举参数（`scope`、`kind`），按服务层的 serde 写法解析；给了认不出算参数错。
fn optional_enum<T: serde::de::DeserializeOwned>(
    params: &Value,
    name: &str,
) -> Result<Option<T>, BridgeError> {
    match params.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => serde_json::from_value(value.clone())
            .map(Some)
            .map_err(|_| bad_param(name)),
    }
}

/// 必填的枚举参数。
fn required_enum<T: serde::de::DeserializeOwned>(
    params: &Value,
    name: &str,
) -> Result<T, BridgeError> {
    optional_enum(params, name)?.ok_or_else(|| bad_param(name))
}

/// 字符串数组参数；`required` 为假时不给按空数组。
fn string_list(params: &Value, name: &str, required: bool) -> Result<Vec<String>, BridgeError> {
    match params.get(name) {
        None | Some(Value::Null) if !required => Ok(Vec::new()),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                item.as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| bad_param(name))
            })
            .collect(),
        _ => Err(bad_param(name)),
    }
}

/// `{deleted: true, id}`。
fn deleted(id: &str) -> Value {
    json!({ "deleted": true, "id": id })
}

/// 起桥时挂一次：宿主 `thread_memory_changed` → 同名广播；落后丢事件时补一条不带 `thread_id` 的。
pub(super) fn spawn_forwarder() {
    host_feed::forward(
        THREAD_MEMORY_CHANGED,
        |payload| {
            if broadcast::has_subscribers() {
                broadcast::publish(events::THREAD_MEMORY_CHANGED, payload);
            }
        },
        |_| {
            if broadcast::has_subscribers() {
                broadcast::publish(events::THREAD_MEMORY_CHANGED, json!({}));
            }
        },
    );
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
