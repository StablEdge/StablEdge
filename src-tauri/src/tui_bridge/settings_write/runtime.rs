//! `settings.runtime.get/set`（N10）：编排开关、细粒度待办、最大迭代、子代理并发，都在 sidecar 通用设置里，
//! 写走 `settings_core::general::patch`（只 PUT sidecar，不持账号写锁）。

use serde_json::{Map, Value};

use super::{base, errors, pick, state, Kind};
use crate::host::context::HostContext;
use crate::settings_core::general::{self, fields as general_fields, GeneralError};
use crate::settings_core::SettingsInitiator;
use crate::tui_bridge::protocol::BridgeResult;
use crate::tui_bridge::protocol_settings_write::{fields, methods};

pub(super) const METHODS: [&str; 2] = [methods::RUNTIME_GET, methods::RUNTIME_SET];

/// 本 section 的字段与类型（应答也按这个顺序带）。
const FIELDS: [(&str, Kind); 4] = [
    (general_fields::HARNESS_ENABLED, Kind::Bool),
    (general_fields::LITE_GRANULAR_TODOS_ENABLED, Kind::Bool),
    (general_fields::MAX_ITERATIONS, Kind::Count),
    (general_fields::SUBAGENT_MAX_CONCURRENCY, Kind::Count),
];
/// 带上下限的字段（`limits` 取自 sidecar）。
const LIMITED: [&str; 2] = [
    general_fields::MAX_ITERATIONS,
    general_fields::SUBAGENT_MAX_CONCURRENCY,
];

pub(super) async fn dispatch(ctx: &HostContext, method: &str, params: &Value) -> BridgeResult {
    if method == methods::RUNTIME_GET {
        let data = general::read(ctx).await.map_err(errors::from_general)?;
        return Ok(shape(&data));
    }
    set(ctx, params).await
}

/// sidecar 通用设置的 `data` → 本 section 的应答（字段缺失为 `null`；老 sidecar 没带 `limits` 也为 `null`）。
pub(super) fn shape(data: &Value) -> Value {
    let mut out = Map::new();
    for (field, _) in FIELDS {
        out.insert(
            field.to_owned(),
            data.get(field).cloned().unwrap_or(Value::Null),
        );
    }
    let limits: Map<String, Value> = LIMITED
        .iter()
        .filter_map(|field| {
            data.get(general_fields::LIMITS)?
                .get(*field)
                .map(|limit| ((*field).to_owned(), limit.clone()))
        })
        .collect();
    out.insert(
        fields::LIMITS.to_owned(),
        if limits.is_empty() {
            Value::Null
        } else {
            Value::Object(limits)
        },
    );
    Value::Object(out)
}

async fn set(ctx: &HostContext, params: &Value) -> BridgeResult {
    let state = state(ctx)?;
    crate::tui_bridge::manage::check_scope(state, methods::RUNTIME_SET)?;
    let mut changes = pick(params, &FIELDS)?;
    // 宿主独占的确认开关原样交给 core，由它回 HOST_ONLY（经通用设置写这一项一律拒绝）。
    if let Some(value) = params.get(general_fields::CONFIRMATION_ENABLED) {
        changes.insert(
            general_fields::CONFIRMATION_ENABLED.to_owned(),
            value.clone(),
        );
    }
    let written = general::patch(ctx, changes, base(params), SettingsInitiator::Terminal)
        .await
        .map_err(|error| match error {
            GeneralError::Stale { current } => errors::stale(shape(&current)),
            other => errors::from_general(other),
        })?;
    Ok(shape(&written))
}
