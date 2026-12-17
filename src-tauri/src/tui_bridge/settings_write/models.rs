//! `settings.models.get/set`（N7）：角色模型（含各槽思考强度）、兜底模型链、提示词缓存时长。
//!
//! 跨三个存储：角色模型在 sidecar（宿主另存副本），兜底链在宿主用户库（整表推给 sidecar），提示词缓存在
//! sidecar 通用设置。写都交给 `settings_core`（`models::write_assignments` / `write_fallback`、
//! `general::patch`），顺序固定为角色模型 → 兜底链 → 提示词缓存，写到一半失败回
//! `TUI_BRIDGE_SETTINGS_PARTIAL`。前两步要落本地盘，整次写入持账号写锁（图形版写角色模型同样持锁过 PUT）。

use serde_json::{json, Map, Value};

use super::{after, base, errors, pick, state, Kind};
use crate::commands::agent::constants::agent_codes;
use crate::commands::agent::fallback_models_store::{normalize, MAX_FALLBACK_CHAIN_LENGTH};
use crate::commands::agent::models::enabled_model_keys;
use crate::host::context::HostContext;
use crate::settings_core::general::{self, fields as general_fields};
use crate::settings_core::models::{self as models_core, ModelsError, PROMPT_CACHE_TTLS};
use crate::settings_core::SettingsInitiator;
use crate::state::AppState;
use crate::tui_bridge::protocol::{BridgeError, BridgeResult};
use crate::tui_bridge::protocol_settings_write::{fields, methods};
use crate::tui_bridge::LOG_TARGET;

pub(super) const METHODS: [&str; 2] = [methods::MODELS_GET, methods::MODELS_SET];

/// 参数里的字段与类型（顺序就是写入顺序）。
const FIELDS: [(&str, Kind); 4] = [
    (fields::ASSIGNMENTS, Kind::Object),
    (fields::EFFORTS, Kind::Object),
    (fields::FALLBACK_MODELS, Kind::TextList),
    (fields::PROMPT_CACHE_TTL, Kind::Text),
];

/// sidecar 成功信封里放指派表的字段。
const ENVELOPE_DATA: &str = "data";
/// sidecar 拿不到授权目录（可重试，按没就绪回；`python/app/api/settings_models.py`）。
const CODE_POLICY_UNAVAILABLE: &str = "MODEL_POLICY_UNAVAILABLE";
/// 取值不对时的 `detail`。
const DETAIL_UNKNOWN_SLOT: &str = "unknown model slot";
const DETAIL_SLOT_VALUE: &str = "expected a model key, auto or null";
const DETAIL_TTL: &str = "unsupported prompt cache ttl";

pub(super) async fn dispatch(ctx: &HostContext, method: &str, params: &Value) -> BridgeResult {
    let state = state(ctx)?;
    if method == methods::MODELS_GET {
        return Ok(current(ctx, state).await);
    }
    set(ctx, state, params).await
}

/// 当前应答：哪一处读不到，那几项就是 `null`（可用模型为空数组），其余照常。
async fn current(ctx: &HostContext, state: &AppState) -> Value {
    let envelope = models_core::read_assignments(state).await.ok();
    let fallback = models_core::read_fallback(&state.user_root())
        .ok()
        .flatten();
    let general = general::read(ctx).await.ok();
    let catalog = enabled_model_keys(state).await;
    shape(envelope.as_ref(), fallback, general.as_ref(), &catalog)
}

/// 指派值 → 线上形状：没指派（空、`auto`、非字符串）为 `auto`。
fn slot_value(value: &Value) -> Value {
    value
        .as_str()
        .map(str::trim)
        .filter(|key| !key.is_empty() && !key.eq_ignore_ascii_case(fields::AUTO))
        .map_or_else(|| Value::from(fields::AUTO), Value::from)
}

pub(super) fn shape(
    envelope: Option<&Value>,
    fallback: Option<Vec<String>>,
    general: Option<&Value>,
    catalog: &[String],
) -> Value {
    let data = envelope
        .and_then(|envelope| envelope.get(ENVELOPE_DATA))
        .and_then(Value::as_object);
    let (assignments, efforts, slots) = match data {
        Some(data) => {
            let slot_map: Map<String, Value> = data
                .iter()
                .filter(|(slot, _)| slot.as_str() != fields::EFFORTS)
                .map(|(slot, value)| (slot.clone(), slot_value(value)))
                .collect();
            let slots: Vec<Value> = slot_map.keys().cloned().map(Value::from).collect();
            let efforts = data.get(fields::EFFORTS).cloned().unwrap_or(json!({}));
            (Value::Object(slot_map), efforts, Value::Array(slots))
        }
        None => (Value::Null, Value::Null, Value::Null),
    };
    let ttl = general
        .and_then(|data| data.get(general_fields::PROMPT_CACHE_TTL))
        .cloned()
        .unwrap_or(Value::Null);
    json!({
        fields::ASSIGNMENTS: assignments,
        fields::EFFORTS: efforts,
        fields::SLOTS: slots,
        fields::MODELS: catalog,
        fields::FALLBACK_MODELS: fallback,
        fields::PROMPT_CACHE_TTL: ttl,
        fields::PROMPT_CACHE_TTLS: PROMPT_CACHE_TTLS,
        fields::LIMITS: { fields::FALLBACK_MODELS: { fields::MAX_ITEMS: MAX_FALLBACK_CHAIN_LENGTH } },
    })
}

/// `base` 和当前值一致：对象（`assignments` / `efforts`）只比它带的槽位，其余整值比。
pub(super) fn base_matches(current: &Value, base: &Map<String, Value>) -> bool {
    base.iter().all(|(field, expected)| {
        let actual = &current[field.as_str()];
        match (expected, actual) {
            (Value::Object(sub), Value::Object(_)) => sub
                .iter()
                .all(|(slot, value)| actual.get(slot).unwrap_or(&Value::Null) == value),
            _ => actual == expected,
        }
    })
}

/// 参数 → sidecar `ModelConfigUpdate`：只放真变了的槽位（`auto` / `null` 即清槽），`efforts` 原样带上。
/// 都没变为 `None`。
pub(super) fn assignment_body(
    current: &Value,
    wanted: &Map<String, Value>,
) -> Result<Option<Value>, BridgeError> {
    let mut body = Map::new();
    let known = current[fields::SLOTS].as_array();
    if let Some(slots) = wanted.get(fields::ASSIGNMENTS).and_then(Value::as_object) {
        for (slot, value) in slots {
            if known.is_some_and(|known| {
                !known
                    .iter()
                    .any(|name| name.as_str() == Some(slot.as_str()))
            }) {
                return Err(errors::invalid(fields::ASSIGNMENTS, DETAIL_UNKNOWN_SLOT));
            }
            if !(value.is_string() || value.is_null()) {
                return Err(errors::invalid(fields::ASSIGNMENTS, DETAIL_SLOT_VALUE));
            }
            let next = slot_value(value);
            if current[fields::ASSIGNMENTS][slot.as_str()] == next {
                continue;
            }
            let wire = if next == fields::AUTO {
                Value::Null
            } else {
                next
            };
            body.insert(slot.clone(), wire);
        }
    }
    if let Some(efforts) = wanted.get(fields::EFFORTS).and_then(Value::as_object) {
        if !efforts.is_empty() {
            body.insert(fields::EFFORTS.to_owned(), Value::Object(efforts.clone()));
        }
    }
    Ok((!body.is_empty()).then_some(Value::Object(body)))
}

/// `core` 的错误 → 桥错误（`field` 是这一步对应的参数名）。
pub(super) fn from_error(field: &str, error: ModelsError) -> BridgeError {
    match error {
        ModelsError::NotReady => errors::unavailable(),
        ModelsError::Http { step, detail } => {
            tracing::warn!(target: LOG_TARGET, step, %detail, "model settings request failed");
            errors::unavailable()
        }
        ModelsError::Rejected { code, .. }
            if code == CODE_POLICY_UNAVAILABLE || code == agent_codes::OP_FAILED =>
        {
            errors::unavailable()
        }
        ModelsError::Rejected { code, .. } => errors::invalid(field, &code),
        ModelsError::Storage(reason) => {
            tracing::warn!(target: LOG_TARGET, %reason, "model settings persist failed");
            errors::write_failed()
        }
    }
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

async fn set(ctx: &HostContext, state: &AppState, params: &Value) -> BridgeResult {
    let wanted = pick(params, &FIELDS)?;
    let ttl = wanted.get(fields::PROMPT_CACHE_TTL);
    if ttl.is_some_and(|ttl| {
        !PROMPT_CACHE_TTLS
            .iter()
            .any(|known| ttl.as_str() == Some(*known))
    }) {
        return Err(errors::invalid(fields::PROMPT_CACHE_TTL, DETAIL_TTL));
    }
    let _guard = crate::tui_bridge::manage::write_guard(state, methods::MODELS_SET).await?;
    let now = current(ctx, state).await;
    if base(params).is_some_and(|base| !base_matches(&now, base)) {
        return Err(errors::stale(now));
    }
    let initiator = SettingsInitiator::Terminal;
    let mut applied: Vec<&str> = Vec::new();
    if let Some(body) = assignment_body(&now, &wanted)? {
        models_core::write_assignments(ctx, state, &body, initiator)
            .await
            .map_err(|error| from_error(fields::ASSIGNMENTS, error))?;
        applied.push(fields::ASSIGNMENTS);
    }
    if let Some(list) = wanted.get(fields::FALLBACK_MODELS) {
        let next = normalize(&strings(list));
        if now[fields::FALLBACK_MODELS] != Value::from(next.clone()) {
            models_core::write_fallback(ctx, state, &next, initiator)
                .await
                .map_err(|error| {
                    let field = fields::FALLBACK_MODELS;
                    after(&applied, field, from_error(field, error))
                })?;
            applied.push(fields::FALLBACK_MODELS);
        }
    }
    if let Some(ttl) = ttl.filter(|ttl| now[fields::PROMPT_CACHE_TTL] != **ttl) {
        let mut changes = Map::new();
        changes.insert(general_fields::PROMPT_CACHE_TTL.to_owned(), ttl.clone());
        general::patch(ctx, changes, None, initiator)
            .await
            .map_err(|error| {
                after(
                    &applied,
                    fields::PROMPT_CACHE_TTL,
                    errors::from_general(error),
                )
            })?;
    }
    Ok(current(ctx, state).await)
}

#[cfg(test)]
#[path = "models_tests.rs"]
mod tests;
