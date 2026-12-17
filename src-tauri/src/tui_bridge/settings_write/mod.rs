//! 终端改设置（方案 C N7–N12，§90），常量在 `protocol_settings_write.rs`。
//!
//! 分派：`routes.rs` 在只读的 `settings::handles`（认 `settings.` 前缀）**之前**问 [`handles`]，这里按
//! [`methods::ALL`] 精确认领，所以只读的 `settings.safety` 照旧归 `settings.rs`。每个 section 一个文件
//! `<section>.rs`，导出 `METHODS` 和 `dispatch`；本文件只汇总（[`SECTIONS`]）和放共用的小工具。
//!
//! 写入都调 `settings_core` 的同一个函数（图形版命令也调它），发起方一律传
//! `SettingsInitiator::Terminal`。**写后通知**：core 的写入函数成功后自己调
//! `settings_core::notify::changed`（图形版窗口和所有终端各一份），桥不重复发；支6、支9b、支10 新加的
//! section 也必须经这个钩子。已有专用事件的写入（全局确认开关、单对话访问范围）照旧由各自的写入函数发。
//!
//! 锁：本地落盘的写用 `manage::write_guard`（签令牌 + 持账号写锁）；只 PUT sidecar 的写用
//! `manage::check_scope`（不持锁过网络 I/O）。放宽安全的改动要两步确认，确认后写成功再记一条
//! `settings_audit` 审计日志（见 `safety.rs`）。

mod errors;
mod models;
mod prompt_supplement;
mod runtime;
mod safety;
mod subagent_ws;
mod web_research;

use serde_json::{json, Map, Value};

use super::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED;
use super::protocol::{BridgeError, BridgeResult};
use super::protocol_settings_write::{capabilities as caps, fields, methods};
use super::text::localized;
use crate::host::context::HostContext;

/// 把 `settings_changed` 推给所有终端（`settings_core::notify::changed` 调，载荷由它定）；返回收到的连接数。
pub(crate) fn publish_settings_changed(data: Value) -> usize {
    super::broadcast::publish(
        super::protocol_settings_write::events::SETTINGS_CHANGED,
        data,
    )
}

/// 单测订阅终端广播（桥外模块核对推给终端的那一份）。
#[cfg(test)]
pub(crate) fn subscribe_broadcast_for_test() -> tokio::sync::broadcast::Receiver<String> {
    super::broadcast::subscribe()
}

/// 已实现的 section 的能力串 `settings.write.<section>`，顺序就是线上顺序（以后只增不改）。
/// 加 section：这里加一项，[`dispatch`] 加一个分支，方法名进 [`methods::ALL`]（单测核对三处一致）。
const SECTIONS: [&str; 6] = [
    caps::WRITE_RUNTIME,
    caps::WRITE_PROMPT_SUPPLEMENT,
    caps::WRITE_SAFETY,
    caps::WRITE_WEB_RESEARCH,
    caps::WRITE_SUBAGENT_WS,
    caps::WRITE_MODELS,
];

/// 这个方法归不归这里（精确匹配，排在只读 `settings.*` 前面问）。
pub(super) fn handles(method: &str) -> bool {
    methods::ALL.contains(&method)
}

/// `hello.host.capabilities` 里本族的能力串：总开关，再按 [`SECTIONS`] 的顺序各一项。
pub(super) fn capabilities() -> Vec<&'static str> {
    let mut list = vec![caps::WRITE];
    list.extend(SECTIONS);
    list
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    let ctx = crate::host::context().map_err(|_| errors::unavailable())?;
    if runtime::METHODS.contains(&method) {
        return runtime::dispatch(ctx, method, params).await;
    }
    if prompt_supplement::METHODS.contains(&method) {
        return prompt_supplement::dispatch(ctx, method, params).await;
    }
    if safety::METHODS.contains(&method) {
        return safety::dispatch(ctx, method, params).await;
    }
    if web_research::METHODS.contains(&method) {
        return web_research::dispatch(ctx, method, params).await;
    }
    if subagent_ws::METHODS.contains(&method) {
        return subagent_ws::dispatch(ctx, method, params).await;
    }
    if models::METHODS.contains(&method) {
        return models::dispatch(ctx, method, params).await;
    }
    Err(super::manage::unsupported(method))
}

/// `AppState`；宿主还没就绪时回 `TUI_BRIDGE_SETTINGS_UNAVAILABLE`。
fn state(ctx: &HostContext) -> Result<&crate::state::AppState, BridgeError> {
    ctx.try_state().ok_or_else(errors::unavailable)
}

/// 请求里的 `base`（没带或不是对象为 `None`）。
fn base(params: &Value) -> Option<&Map<String, Value>> {
    params.get(fields::BASE).and_then(Value::as_object)
}

/// 参数的类型（只认这几种；类型不对回 `TUI_BRIDGE_SETTINGS_INVALID`）。
#[derive(Clone, Copy)]
enum Kind {
    Bool,
    /// 非负整数。
    Count,
    /// 非负整数或 `null`（`null` 表示不限）。
    CountOrNull,
    Text,
    /// 字符串数组。
    TextList,
    /// JSON 对象（里面的值由各 section 自己查）。
    Object,
}

/// 类型不对时 `detail` 里写的期望类型。
const EXPECTED_BOOL: &str = "expected a boolean";
const EXPECTED_COUNT: &str = "expected a non-negative integer";
const EXPECTED_COUNT_OR_NULL: &str = "expected a non-negative integer or null";
const EXPECTED_TEXT: &str = "expected a string";
const EXPECTED_TEXT_LIST: &str = "expected an array of strings";
const EXPECTED_OBJECT: &str = "expected an object";

fn check_kind(field: &str, value: &Value, kind: Kind) -> Result<(), BridgeError> {
    let (ok, expected) = match kind {
        Kind::Bool => (value.is_boolean(), EXPECTED_BOOL),
        Kind::Count => (value.is_u64(), EXPECTED_COUNT),
        Kind::CountOrNull => (value.is_u64() || value.is_null(), EXPECTED_COUNT_OR_NULL),
        Kind::Text => (value.is_string(), EXPECTED_TEXT),
        Kind::TextList => (
            value
                .as_array()
                .is_some_and(|items| items.iter().all(Value::is_string)),
            EXPECTED_TEXT_LIST,
        ),
        Kind::Object => (value.is_object(), EXPECTED_OBJECT),
    };
    if ok {
        Ok(())
    } else {
        Err(errors::invalid(field, expected))
    }
}

/// 从参数里挑出 `specs` 列的字段（没带的跳过），逐个查类型。
fn pick(params: &Value, specs: &[(&str, Kind)]) -> Result<Map<String, Value>, BridgeError> {
    let mut out = Map::new();
    for (field, kind) in specs {
        let Some(value) = params.get(*field) else {
            continue;
        };
        check_kind(field, value, *kind)?;
        out.insert((*field).to_owned(), value.clone());
    }
    Ok(out)
}

/// 跨存储写入时前面已经写成了一部分：回 PARTIAL；一项都没写成回它本来的错误。
fn after(applied: &[&str], field: &str, error: BridgeError) -> BridgeError {
    if applied.is_empty() {
        error
    } else {
        errors::partial(applied, field, &error)
    }
}

/// 参数不合法（缺必填项）：沿用管理面的 `TUI_BRIDGE_BAD_REQUEST`（带参数名）。
fn bad_param(name: &str) -> BridgeError {
    super::manage::bad_param(name)
}

/// 一项要写的改动（确认清单与审计日志用）。
#[derive(Debug, Clone, PartialEq)]
struct Change {
    field: &'static str,
    from: Value,
    to: Value,
}

/// 放宽类改动没带 `confirm: true`：什么都没写，回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED` 和要确认的清单。
fn confirm_required(changes: &[Change]) -> BridgeError {
    let list: Vec<Value> = changes
        .iter()
        .map(|change| {
            json!({
                fields::FIELD: change.field,
                fields::FROM: change.from,
                fields::TO: change.to,
            })
        })
        .collect();
    localized(MANAGE_CONFIRM_REQUIRED, errors::keys::CONFIRM_LOOSEN, &[])
        .with_field(fields::CHANGES, Value::Array(list))
}

/// 请求带了 `confirm: true`（放宽类改动的第二步）。
fn confirmed(params: &Value) -> bool {
    params.get(fields::CONFIRM).and_then(Value::as_bool) == Some(true)
}

/// 审计日志的 target（放宽类改动确认后写成功才记）。
const AUDIT_TARGET: &str = "settings_audit";

/// 放宽类改动写成功后记一条：只有字段名与前后值（都是开关或枚举，不含正文）。
fn audit(section: &str, change: &Change) {
    let (from, to) = (change.from.to_string(), change.to.to_string());
    tracing::info!(
        target: AUDIT_TARGET,
        section,
        field = change.field,
        from = %from,
        to = %to,
        initiator = crate::settings_core::INITIATOR_TERMINAL,
        "settings loosened"
    );
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
