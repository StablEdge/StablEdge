//! 角色模型与兜底模型链（方案 C N7）。提示词缓存时长在 sidecar 通用设置里，走 [`super::general::patch`]。
//!
//! - 角色模型：sidecar `/api/v1/settings/models`（只记内存）。写成功后宿主另存一份
//!   （`commands::agent::model_assignments_store`），读到空表时用它恢复。图形版
//!   `agent_model_assignments_get/update` 与终端桥都调这里（从 `commands/agent/models.rs` 抽出）。
//! - 兜底链：宿主为准，存在用户库运行时表（`commands::agent::fallback_models_store`）；写入时整表推给
//!   sidecar（sidecar 没就绪就只存，就绪时由 `restore_on_sidecar_start` 推回去）。
//!
//! 写成功后发 `settings_changed(models)`（字段是改到的槽位名、`efforts` 或 `fallback_models`）。
//! 调用方负责持账号写锁。错误结构化：图形版命令映射回原来的 `agent_*` 错误，桥映射成 §90。

use std::path::Path;

use serde_json::Value;

use super::{notify, SettingsInitiator};
use crate::commands::agent::constants::sidecar_routes;
use crate::commands::agent::fallback_models_store::{
    normalize, store_fallback_models, stored_fallback_models,
};
use crate::commands::agent::model_assignments_store;
use crate::commands::agent::models::validate_assignment_envelope;
use crate::commands::error::SerializableError;
use crate::host::context::HostContext;
use crate::sidecar::client::SidecarRequest;
use crate::sidecar::{SidecarHttp, SidecarHttpError};
use crate::state::AppState;
use crate::tui_bridge::protocol_settings_write::sections;

/// 字段名（`settings_changed.fields` 与终端协议）。
pub(crate) mod fields {
    pub(crate) const FALLBACK_MODELS: &str = "fallback_models";
}

/// 提示词缓存时长的可选值（sidecar `settings_routes.py` 的 `Literal["5m", "1h"]`，按展示顺序）。
pub(crate) const PROMPT_CACHE_TTLS: [&str; 2] = ["5m", "1h"];

/// 失败在哪一步（图形版错误文案 `<op>.<step>: <e>` 的 `step`）。
pub(crate) mod steps {
    pub(crate) const REQUEST: &str = "request";
    pub(crate) const STATUS: &str = "status";
    pub(crate) const PARSE: &str = "parse";
    pub(crate) const PERSIST: &str = "persist";
}

/// 兜底链推送的超时（sidecar 只是换一份内存表）。
const PUSH_TIMEOUT_SECS: u64 = 5;
/// sidecar 兜底链信封里的字段。
const ENVELOPE_SUCCESS: &str = "success";
const ENVELOPE_CODE: &str = "code";
const ENVELOPE_ERROR: &str = "error";
const MODELS_POINTER: &str = "/data/models";
const BODY_MODELS: &str = "models";
/// sidecar 拒了兜底链但没给码。
const CODE_FALLBACK_REJECTED: &str = "FALLBACK_MODELS_REJECTED";

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum ModelsError {
    /// sidecar 没就绪（没有端口）。
    NotReady,
    /// 请求、状态码或解析失败：`detail` 只进日志 / 图形版错误文案。
    Http { step: &'static str, detail: String },
    /// sidecar 业务拒绝（`success: false`）：原样的码和（已脱敏的）文案。
    Rejected { code: String, message: String },
    /// 宿主落盘失败（sidecar 已经写进去了）。
    Storage(String),
}

impl ModelsError {
    /// 出错的那一步（日志与图形版错误文案用）；没就绪、业务拒绝不属于哪一步。
    pub(crate) fn step(&self) -> Option<&'static str> {
        match self {
            Self::Http { step, .. } => Some(*step),
            Self::Storage(_) => Some(steps::PERSIST),
            Self::NotReady | Self::Rejected { .. } => None,
        }
    }
}

impl From<SerializableError> for ModelsError {
    fn from(error: SerializableError) -> Self {
        Self::Rejected {
            code: error.code,
            message: error.message,
        }
    }
}

async fn current_generation(state: &AppState) -> Result<u64, ModelsError> {
    (*state.sidecar_generation.read().await).ok_or(ModelsError::NotReady)
}

fn http(step: &'static str) -> impl FnOnce(SidecarHttpError) -> ModelsError {
    move |error| ModelsError::Http {
        step,
        detail: error.to_string(),
    }
}

/// 发一次请求、回 JSON（GET 不带超时，与原图形版命令一致）。
async fn send(request: SidecarRequest) -> Result<Value, ModelsError> {
    request
        .send()
        .await
        .map_err(http(steps::REQUEST))?
        .error_for_status()
        .map_err(http(steps::STATUS))?
        .json::<Value>()
        .await
        .map_err(http(steps::PARSE))
}

/// 当前角色模型（sidecar 的成功信封）。sidecar 在宿主不知情时换过进程也是空表：用落盘的那份补回去。
pub(crate) async fn read_assignments(state: &AppState) -> Result<Value, ModelsError> {
    let generation = current_generation(state).await?;
    let client = SidecarHttp::new(None).pinned(generation);
    let payload = send(client.get(sidecar_routes::SETTINGS_MODELS)).await?;
    let payload = validate_assignment_envelope(payload)?;
    if model_assignments_store::concrete_assignments(&payload).is_empty() {
        match model_assignments_store::push_stored_assignments(generation, &state.user_root()).await
        {
            Ok(Some(restored)) => return Ok(restored),
            Ok(None) => {}
            Err(error) => tracing::warn!("model assignments could not be restored: {error}"),
        }
    }
    Ok(payload)
}

/// 部分更新角色模型：`body` 同 sidecar `ModelConfigUpdate`（槽位省略 = 不改、`null` = 清槽，`efforts`
/// 可选）。写成功后落盘副本、发通知，回 sidecar 的成功信封。
pub(crate) async fn write_assignments(
    ctx: &HostContext,
    state: &AppState,
    body: &Value,
    initiator: SettingsInitiator,
) -> Result<Value, ModelsError> {
    let generation = current_generation(state).await?;
    let client = SidecarHttp::new(None).pinned(generation);
    let payload = send(client.put(sidecar_routes::SETTINGS_MODELS).json(body)).await?;
    let payload = validate_assignment_envelope(payload)?;
    model_assignments_store::store_assignments(&state.user_root(), &payload)
        .map_err(ModelsError::Storage)?;
    let changed: Vec<&str> = body
        .as_object()
        .map(|object| object.keys().map(String::as_str).collect())
        .unwrap_or_default();
    if !changed.is_empty() {
        notify::changed(ctx, sections::MODELS, &changed, initiator);
    }
    Ok(payload)
}

/// 宿主存的兜底链；还没存过（图形版尚未迁移）为 `None`。
pub(crate) fn read_fallback(user_root: &Path) -> Result<Option<Vec<String>>, ModelsError> {
    stored_fallback_models(user_root).map_err(ModelsError::Storage)
}

/// 整表推给 sidecar，回 sidecar 收下的链。
pub(crate) async fn push_fallback(
    generation: u64,
    models: &[String],
) -> Result<Vec<String>, ModelsError> {
    let url = sidecar_routes::SETTINGS_FALLBACK_MODELS;
    let body = serde_json::json!({ BODY_MODELS: models });
    let client = SidecarHttp::with_timeout(std::time::Duration::from_secs(PUSH_TIMEOUT_SECS))
        .pinned(generation);
    let payload = send(client.put(url).json(&body)).await?;
    if payload.get(ENVELOPE_SUCCESS).and_then(Value::as_bool) != Some(true) {
        let text = |key: &str| payload.get(key).and_then(Value::as_str).map(str::to_owned);
        return Err(ModelsError::Rejected {
            code: text(ENVELOPE_CODE).unwrap_or_else(|| CODE_FALLBACK_REJECTED.to_owned()),
            message: text(ENVELOPE_ERROR).unwrap_or_default(),
        });
    }
    let accepted: Vec<String> = payload
        .pointer(MODELS_POINTER)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_else(|| models.to_vec());
    Ok(accepted)
}

/// 整表替换兜底链（先规整）。和宿主存的相同就不写、不通知；sidecar 就绪时先推（被拒就什么都不存），
/// 没就绪只存。回写入后的链。
pub(crate) async fn write_fallback(
    ctx: &HostContext,
    state: &AppState,
    models: &[String],
    initiator: SettingsInitiator,
) -> Result<Vec<String>, ModelsError> {
    let next = normalize(models);
    let root = state.user_root();
    if read_fallback(&root)?.as_deref() == Some(next.as_slice()) {
        return Ok(next);
    }
    let saved = match current_generation(state).await {
        Ok(generation) => normalize(&push_fallback(generation, &next).await?),
        Err(_) => next,
    };
    store_fallback_models(&root, &saved).map_err(ModelsError::Storage)?;
    notify::changed(ctx, sections::MODELS, &[fields::FALLBACK_MODELS], initiator);
    Ok(saved)
}

#[cfg(test)]
#[path = "models_tests.rs"]
mod tests;
