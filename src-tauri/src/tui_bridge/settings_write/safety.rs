//! `settings.safety.get/set`（N8w）：执行确认、等待时间与卡片时限、全局与单对话访问范围、终端日志读取、
//! 命令行无人值守权限（Q-318 S1）。
//!
//! 读沿用只读 `settings.safety` 的三处读取（[`safety_inputs`]），另带卡片类别全集与等待时间的上下限。
//! 写交给 `settings_core::safety`，按固定顺序跨四个存储：前两步走网络（只核对作用域，不持锁），后两步
//! 落本地盘（持账号写锁）；写到一半失败回 `TUI_BRIDGE_SETTINGS_PARTIAL`。写之前在这里先做完能做的检查
//! （`base`、取值、上下限、卡片类别），尽量不让失败落在半路上。
//!
//! 放宽类改动（关掉执行确认、访问范围改成 `full`、打开终端日志读取、命令行权限往宽改）要两步：第一次不带 `confirm`
//! 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED` 和改动清单，什么都不写；带 `confirm: true` 重发才写，写成功后
//! 每项放宽记一条 `settings_audit`。往紧里改、加不计时的卡片类别都不算放宽。

use serde_json::{Map, Value};

use super::{
    audit, bad_param, base, check_kind, confirm_required, confirmed, errors, pick, state, Change,
    Kind,
};
use crate::channel::config::RemotePermission;
use crate::host::context::HostContext;
use crate::settings_core::safety::{
    self as safety_core, fields as safety_fields, SafetyFailure, SafetyPatch, SafetyStepError,
    ThreadScope,
};
use crate::settings_core::{general::fields as general_fields, SettingsInitiator};
use crate::thread_access_scope::ScopeValue;
use crate::tui_bridge::protocol::{BridgeError, BridgeResult};
use crate::tui_bridge::protocol_settings_write::{fields, methods, sections};
use crate::tui_bridge::settings::{safety_inputs, safety_json, SafetyInputs};

pub(super) const METHODS: [&str; 2] = [methods::SAFETY_GET, methods::SAFETY_SET];

/// 参数里的字段与类型（顺序就是写入顺序，也是确认清单的顺序）。
const FIELDS: [(&str, Kind); 7] = [
    (safety_fields::CONFIRMATION_ENABLED, Kind::Bool),
    (safety_fields::APPROVAL_TIMEOUT_SECONDS, Kind::Count),
    (safety_fields::UNTIMED_CARD_CATEGORIES, Kind::TextList),
    (safety_fields::ACCESS_SCOPE, Kind::Text),
    (safety_fields::TERMINAL_LOGS_READABLE, Kind::Bool),
    (safety_fields::CLI_UNATTENDED_PROFILE, Kind::Text),
    (safety_fields::THREAD_ACCESS_SCOPE, Kind::Text),
];

/// 取值不对时的 `detail`。
const DETAIL_SCOPE: &str = "expected restricted or full";
const DETAIL_CATEGORY: &str = "unknown card category";
const DETAIL_PROFILE: &str = "expected read-only, workspace-write or full";

pub(super) async fn dispatch(ctx: &HostContext, method: &str, params: &Value) -> BridgeResult {
    let state = state(ctx)?;
    let thread_id = thread_id(params)?;
    if method == methods::SAFETY_GET {
        return Ok(shape(&safety_inputs(state, thread_id).await?));
    }
    set(ctx, state, params, thread_id).await
}

/// 可选的 `thread_id`（空串、`null` 都当没带）。
fn thread_id(params: &Value) -> Result<Option<String>, BridgeError> {
    match params.get(fields::THREAD_ID) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => {
            check_kind(fields::THREAD_ID, value, Kind::Text)?;
            Ok(value
                .as_str()
                .filter(|id| !id.is_empty())
                .map(str::to_owned))
        }
    }
}

/// 应答：只读 `settings.safety` 的形状（不带凭据库状态）+ 卡片类别全集 + 等待时间上下限。
pub(super) fn shape(inputs: &SafetyInputs) -> Value {
    let mut out = safety_json(inputs);
    let general = inputs.general.as_ref();
    let categories = general
        .and_then(|data| data.get(general_fields::CARD_TIMEOUT_CATEGORIES))
        .cloned()
        .unwrap_or(Value::Null);
    let limit = general
        .and_then(|data| data.get(general_fields::LIMITS))
        .and_then(|limits| limits.get(safety_fields::APPROVAL_TIMEOUT_SECONDS))
        .cloned();
    let limits = match limit {
        Some(limit) => {
            let mut map = Map::new();
            map.insert(safety_fields::APPROVAL_TIMEOUT_SECONDS.to_owned(), limit);
            Value::Object(map)
        }
        None => Value::Null,
    };
    if let Some(object) = out.as_object_mut() {
        object.insert(fields::CARD_TIMEOUT_CATEGORIES.to_owned(), categories);
        object.insert(fields::LIMITS.to_owned(), limits);
    }
    out
}

/// 应答拍平成参数同名的键（`base` 和改动比对用）：`access_scope` 取全局值，`thread_access_scope` 取生效值。
pub(super) fn flat(current: &Value) -> Map<String, Value> {
    let scope = |key: &str| {
        current
            .get(safety_fields::ACCESS_SCOPE)
            .and_then(|object| object.get(key))
            .cloned()
            .unwrap_or(Value::Null)
    };
    FIELDS
        .iter()
        .map(|(field, _)| {
            let value = match *field {
                safety_fields::ACCESS_SCOPE => scope(fields::SCOPE_GLOBAL),
                safety_fields::THREAD_ACCESS_SCOPE => scope(fields::SCOPE_EFFECTIVE),
                other => current.get(other).cloned().unwrap_or(Value::Null),
            };
            ((*field).to_owned(), value)
        })
        .collect()
}

/// 写之前的取值检查：访问范围只认两个词；等待时间按 sidecar 的上下限；卡片类别必须在全集里
/// （老 sidecar 没给上下限或全集就交给它自己校验）。
pub(super) fn validate(current: &Value, wanted: &Map<String, Value>) -> Result<(), BridgeError> {
    for field in [
        safety_fields::ACCESS_SCOPE,
        safety_fields::THREAD_ACCESS_SCOPE,
    ] {
        if let Some(value) = wanted.get(field) {
            if value.as_str().and_then(ScopeValue::parse).is_none() {
                return Err(errors::invalid(field, DETAIL_SCOPE));
            }
        }
    }
    let profile = safety_fields::CLI_UNATTENDED_PROFILE;
    if wanted
        .get(profile)
        .is_some_and(|value| profile_of(value).is_none())
    {
        return Err(errors::invalid(profile, DETAIL_PROFILE));
    }
    let timeout = safety_fields::APPROVAL_TIMEOUT_SECONDS;
    if let (Some(seconds), Some(limit)) = (
        wanted.get(timeout).and_then(Value::as_u64),
        current
            .get(fields::LIMITS)
            .and_then(|limits| limits.get(timeout)),
    ) {
        let bound = |key: &str| limit.get(key).and_then(Value::as_u64);
        if let (Some(min), Some(max)) = (bound(fields::MIN), bound(fields::MAX)) {
            if !(min..=max).contains(&seconds) {
                return Err(errors::out_of_range(timeout, min, max));
            }
        }
    }
    let untimed = safety_fields::UNTIMED_CARD_CATEGORIES;
    if let (Some(list), Some(known)) = (
        wanted.get(untimed).and_then(Value::as_array),
        current
            .get(fields::CARD_TIMEOUT_CATEGORIES)
            .and_then(Value::as_array),
    ) {
        if list.iter().any(|item| !known.contains(item)) {
            return Err(errors::invalid(untimed, DETAIL_CATEGORY));
        }
    }
    Ok(())
}

/// 真要写的改动（按 [`FIELDS`] 的顺序）。全局访问范围也在改时，单对话那一项即使和当前生效值相同也写：
/// 「与全局相同即跟随全局」要按新的全局值算。
pub(super) fn changes(flat: &Map<String, Value>, wanted: &Map<String, Value>) -> Vec<Change> {
    let global_changes = wanted
        .get(safety_fields::ACCESS_SCOPE)
        .is_some_and(|to| flat.get(safety_fields::ACCESS_SCOPE) != Some(to));
    FIELDS
        .iter()
        .filter_map(|(field, _)| {
            let to = wanted.get(*field)?;
            let from = flat.get(*field).cloned().unwrap_or(Value::Null);
            let pinned = *field == safety_fields::THREAD_ACCESS_SCOPE && global_changes;
            (from != *to || pinned).then(|| Change {
                field,
                from,
                to: to.clone(),
            })
        })
        .collect()
}

fn profile_of(value: &Value) -> Option<RemotePermission> {
    value.as_str().and_then(RemotePermission::parse)
}

/// 放宽类改动：关掉执行确认、访问范围（全局或单对话）改成 `full`、打开终端日志读取、
/// 命令行权限换成更宽的一档。
pub(super) fn is_loosening(change: &Change) -> bool {
    if change.from == change.to {
        return false;
    }
    match change.field {
        safety_fields::CONFIRMATION_ENABLED => change.to == Value::Bool(false),
        safety_fields::ACCESS_SCOPE | safety_fields::THREAD_ACCESS_SCOPE => {
            change.to.as_str() == Some(ScopeValue::Full.as_str())
        }
        safety_fields::TERMINAL_LOGS_READABLE => change.to == Value::Bool(true),
        safety_fields::CLI_UNATTENDED_PROFILE => {
            profile_of(&change.to) > Some(profile_of(&change.from).unwrap_or_default())
        }
        _ => false,
    }
}

/// 改动 → core 的补丁（取值已经 [`validate`] 过）。
pub(super) fn patch_of(changes: &[Change], thread_id: Option<&str>) -> SafetyPatch {
    let mut patch = SafetyPatch::default();
    for change in changes {
        let scope = change.to.as_str().and_then(ScopeValue::parse);
        match change.field {
            safety_fields::CONFIRMATION_ENABLED => patch.confirmation_enabled = change.to.as_bool(),
            safety_fields::ACCESS_SCOPE => patch.access_scope = scope,
            safety_fields::TERMINAL_LOGS_READABLE => {
                patch.terminal_logs_readable = change.to.as_bool();
            }
            safety_fields::CLI_UNATTENDED_PROFILE => {
                patch.cli_unattended_profile = profile_of(&change.to);
            }
            safety_fields::THREAD_ACCESS_SCOPE => {
                patch.thread = thread_id.zip(scope).map(|(id, scope)| ThreadScope {
                    thread_id: id.to_owned(),
                    scope,
                });
            }
            other => {
                patch.general.insert(other.to_owned(), change.to.clone());
            }
        }
    }
    patch
}

/// core 的失败 → 桥错误：一项都没写成回它本来的码，写了一部分回 PARTIAL。
pub(super) fn from_failure(failure: SafetyFailure) -> BridgeError {
    let error = match failure.error {
        SafetyStepError::Confirmation(error) => errors::from_confirmation(error),
        SafetyStepError::General(error) => errors::from_general(error),
        SafetyStepError::UserConfig(error) => errors::from_user_config(error),
        SafetyStepError::Thread(error) => errors::from_thread_scope(error),
    };
    if failure.applied.is_empty() {
        error
    } else {
        errors::partial(&failure.applied, failure.field, &error)
    }
}

async fn set(
    ctx: &HostContext,
    state: &crate::state::AppState,
    params: &Value,
    thread_id: Option<String>,
) -> BridgeResult {
    crate::tui_bridge::manage::check_scope(state, methods::SAFETY_SET)?;
    let wanted = pick(params, &FIELDS)?;
    if wanted.contains_key(safety_fields::THREAD_ACCESS_SCOPE) && thread_id.is_none() {
        return Err(bad_param(fields::THREAD_ID));
    }
    let current = shape(&safety_inputs(state, thread_id.clone()).await?);
    let current_flat = flat(&current);
    if let Some(base) = base(params) {
        let stale = base
            .iter()
            .any(|(field, value)| current_flat.get(field).unwrap_or(&Value::Null) != value);
        if stale {
            return Err(errors::stale(current));
        }
    }
    validate(&current, &wanted)?;
    let pending = changes(&current_flat, &wanted);
    if pending.is_empty() {
        return Ok(current);
    }
    let loosening: Vec<Change> = pending
        .iter()
        .filter(|change| is_loosening(change))
        .cloned()
        .collect();
    if !loosening.is_empty() && !confirmed(params) {
        return Err(confirm_required(&loosening));
    }
    let patch = patch_of(&pending, thread_id.as_deref());
    let initiator = SettingsInitiator::Terminal;
    let applied = safety_core::apply_remote(ctx, &patch, initiator)
        .await
        .map_err(from_failure)?;
    let local = safety_core::user_config_fields(&patch);
    let thread_step = patch
        .thread
        .is_some()
        .then_some(safety_fields::THREAD_ACCESS_SCOPE);
    if let Some(first) = local.first().copied().or(thread_step) {
        let guard = crate::tui_bridge::manage::write_guard(state, methods::SAFETY_SET).await;
        let _guard = match guard {
            Ok(guard) => guard,
            Err(error) if applied.is_empty() => return Err(error),
            Err(error) => return Err(errors::partial(&applied, first, &error)),
        };
        safety_core::apply_local(ctx, &patch, initiator, applied)
            .await
            .map_err(from_failure)?;
    }
    for change in &loosening {
        audit(sections::SAFETY, change);
    }
    Ok(shape(&safety_inputs(state, thread_id).await?))
}

#[cfg(test)]
#[path = "safety_tests.rs"]
mod tests;
