//! `settings.subagent_ws.get/set`（N11）：子代理工作区的回收策略（回收天数、单项目磁盘上限、影子仓库
//! 提醒阈值）与影子仓库排除规则。
//!
//! 跨两个存储：排除规则在 sidecar 通用设置里（`settings_core::general::patch`，不持锁过网络），回收策略
//! 在账号目录的 `gc-policy.json`（`settings_core::subagent_ws::apply_gc_policy`，持账号写锁）。写入顺序
//! 固定为先排除规则后回收策略，写之前先把回收策略的范围查完；排除规则写成了、回收策略没写成回
//! `TUI_BRIDGE_SETTINGS_PARTIAL`。

use serde_json::{json, Map, Value};

use super::{after, base, errors, pick, state, Kind};
use crate::git_worktree::sandbox::SandboxGcPolicy;
use crate::host::context::HostContext;
use crate::settings_core::general::{self, fields as general_fields};
use crate::settings_core::subagent_ws::{
    self as ws_core, fields as ws_fields, GcPolicyPatch, SubagentWsError, LIMITS,
};
use crate::settings_core::SettingsInitiator;
use crate::state::AppState;
use crate::tui_bridge::protocol::{BridgeError, BridgeResult};
use crate::tui_bridge::protocol_settings_write::{fields, methods};
use crate::tui_bridge::LOG_TARGET;

pub(super) const METHODS: [&str; 2] = [methods::SUBAGENT_WS_GET, methods::SUBAGENT_WS_SET];

/// 参数里的字段与类型（顺序就是写入顺序）。
const FIELDS: [(&str, Kind); 4] = [
    (fields::SHADOW_EXCLUDES, Kind::TextList),
    (ws_fields::IDLE_DAYS, Kind::Count),
    (ws_fields::MAX_REPO_GB, Kind::CountOrNull),
    (ws_fields::SHADOW_WARN_GB, Kind::CountOrNull),
];

pub(super) async fn dispatch(ctx: &HostContext, method: &str, params: &Value) -> BridgeResult {
    let state = state(ctx)?;
    if method == methods::SUBAGENT_WS_GET {
        return Ok(current(ctx, state).await);
    }
    set(ctx, state, params).await
}

/// 当前应答：回收策略读本地文件；sidecar 没就绪时排除规则与其上限为 `null`。
async fn current(ctx: &HostContext, state: &AppState) -> Value {
    let general = general::read(ctx).await.ok();
    shape(
        &ws_core::read_gc_policy(&state.user_root()),
        general.as_ref(),
    )
}

/// 应答：`{idle_days, max_repo_gb, shadow_warn_gb, shadow_excludes, limits}`。
pub(super) fn shape(policy: &SandboxGcPolicy, general: Option<&Value>) -> Value {
    let excludes = general
        .and_then(|data| data.get(general_fields::SUBAGENT_SHADOW_EXCLUDES))
        .cloned()
        .unwrap_or(Value::Null);
    let exclude_limits = general
        .and_then(|data| data.get(general_fields::LIMITS))
        .and_then(|limits| limits.get(general_fields::SUBAGENT_SHADOW_EXCLUDES))
        .cloned()
        .unwrap_or(Value::Null);
    let mut limits = Map::new();
    for (field, min, max) in LIMITS {
        limits.insert(
            field.to_owned(),
            json!({ fields::MIN: min, fields::MAX: max }),
        );
    }
    limits.insert(fields::SHADOW_EXCLUDES.to_owned(), exclude_limits);
    json!({
        ws_fields::IDLE_DAYS: policy.idle_days,
        ws_fields::MAX_REPO_GB: policy.max_repo_gb,
        ws_fields::SHADOW_WARN_GB: policy.shadow_warn_gb,
        fields::SHADOW_EXCLUDES: excludes,
        fields::LIMITS: limits,
    })
}

/// 参数 → 回收策略的补丁（类型已经 `pick` 查过；两个 GB 字段的 `null` 即不限 / 不提醒）。
pub(super) fn gc_patch(wanted: &Map<String, Value>) -> GcPolicyPatch {
    let optional = |field: &str| wanted.get(field).map(Value::as_u64);
    GcPolicyPatch {
        idle_days: wanted.get(ws_fields::IDLE_DAYS).and_then(Value::as_u64),
        max_repo_gb: optional(ws_fields::MAX_REPO_GB),
        shadow_warn_gb: optional(ws_fields::SHADOW_WARN_GB),
    }
}

pub(super) fn from_error(error: SubagentWsError) -> BridgeError {
    match error {
        SubagentWsError::OutOfRange { field, min, max } => errors::out_of_range(field, min, max),
        SubagentWsError::Storage(reason) => {
            tracing::warn!(target: LOG_TARGET, %reason, "sandbox gc policy persist failed");
            errors::write_failed()
        }
    }
}

async fn set(ctx: &HostContext, state: &AppState, params: &Value) -> BridgeResult {
    crate::tui_bridge::manage::check_scope(state, methods::SUBAGENT_WS_SET)?;
    let wanted = pick(params, &FIELDS)?;
    let root = state.user_root();
    let now = current(ctx, state).await;
    if let Some(base) = base(params) {
        if base
            .iter()
            .any(|(field, value)| now.get(field).unwrap_or(&Value::Null) != value)
        {
            return Err(errors::stale(now));
        }
    }
    let patch = gc_patch(&wanted);
    ws_core::merge(&ws_core::read_gc_policy(&root), &patch).map_err(from_error)?;
    let initiator = SettingsInitiator::Terminal;
    let mut applied: Vec<&str> = Vec::new();
    if let Some(list) = wanted.get(fields::SHADOW_EXCLUDES) {
        if now.get(fields::SHADOW_EXCLUDES) != Some(list) {
            let mut changes = Map::new();
            changes.insert(
                general_fields::SUBAGENT_SHADOW_EXCLUDES.to_owned(),
                list.clone(),
            );
            general::patch(ctx, changes, None, initiator)
                .await
                .map_err(errors::from_general)?;
            applied.push(fields::SHADOW_EXCLUDES);
        }
    }
    if let Some(first) = patch.fields().first().copied() {
        let _guard = crate::tui_bridge::manage::write_guard(state, methods::SUBAGENT_WS_SET)
            .await
            .map_err(|error| after(&applied, first, error))?;
        ws_core::apply_gc_policy(ctx, &root, &patch, initiator)
            .await
            .map_err(|error| after(&applied, first, from_error(error)))?;
    }
    Ok(current(ctx, state).await)
}

#[cfg(test)]
#[path = "subagent_ws_tests.rs"]
mod tests;
