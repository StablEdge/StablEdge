//! Sidecar agent 模型分配表的读写命令。
//!
//! 包含 [`agent_model_assignments_get`] / [`agent_model_assignments_update`]，
//! 转发到 sidecar `/api/v1/settings/models` 路由；payload 结构由 sidecar
//! 一侧契约决定，宿主层透传 `serde_json::Value`。请求、落盘副本（[`super::model_assignments_store`]）
//! 与空表恢复都在 `settings_core::models`（终端桥调同一份，写后发 `settings_changed`）；这里只管写锁，
//! 并把结构化错误映射回原来的 `agent_step_err("<op>.<step>: <e>")` 形状（[`command_error`]）。
//!
//! 兜底模型链 [`agent_fallback_models_get`] / [`agent_fallback_models_set`]：宿主为准（存用户库，写入时整表
//! 推给 sidecar），图形版以前只存在前端持久化；宿主还没存过时 get 回 `null`，图形版据此迁移一次。
//!
//! 另有 [`enabled_model_keys`]：不是命令，供渠道 `!model` 命令在宿主内部取清单。

use crate::commands::error::{CommandResult, SerializableError};
#[cfg(feature = "gui")]
use crate::commands::scope_guard::account_write_guard;
use crate::security::redaction::redact_and_truncate;
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

use super::constants::{agent_codes, sidecar_routes};
use super::helpers::sidecar_http_client;
#[cfg(feature = "gui")]
use super::helpers::{agent_sidecar_unavailable, agent_step_err};
#[cfg(feature = "gui")]
use crate::settings_core::models::{self as models_core, ModelsError};
#[cfg(feature = "gui")]
use crate::settings_core::SettingsInitiator;

/// 读取 sidecar 当前的 agent 模型分配表。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_model_assignments_get(
    state: State<'_, AppState>,
) -> CommandResult<serde_json::Value> {
    const OP: &str = "agent_model_assignments_get";
    models_core::read_assignments(&state)
        .await
        .map_err(|error| command_error(OP, error))
}

/// `settings_core::models` 的错误 → 原来的命令错误形状（码和文案与抽出之前一致）。
#[cfg(feature = "gui")]
pub(crate) fn command_error(op: &'static str, error: ModelsError) -> SerializableError {
    let step = error.step();
    match (error, step) {
        (ModelsError::NotReady, _) => agent_sidecar_unavailable(op),
        (ModelsError::Rejected { code, message }, _) => SerializableError::new(code, message),
        (ModelsError::Http { detail, .. } | ModelsError::Storage(detail), Some(step)) => {
            agent_step_err(op, step, detail)
        }
        (ModelsError::Http { detail, .. } | ModelsError::Storage(detail), None) => {
            SerializableError::new(agent_codes::OP_FAILED, detail)
        }
    }
}

/// 只接受显式 `success: true`；业务失败和畸形信封都转换成 IPC reject。
pub(crate) fn validate_assignment_envelope(
    payload: serde_json::Value,
) -> CommandResult<serde_json::Value> {
    match payload.get("success").and_then(serde_json::Value::as_bool) {
        Some(true) => return Ok(payload),
        Some(false) => {}
        None => {
            return Err(SerializableError::new(
                agent_codes::OP_FAILED,
                "Sidecar 模型分配响应格式无效",
            ));
        }
    }
    let code = payload
        .get("code")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|code| !code.is_empty())
        .unwrap_or(agent_codes::OP_FAILED);
    let message = payload
        .get("error")
        .and_then(serde_json::Value::as_str)
        .filter(|message| !message.trim().is_empty())
        .map(|message| redact_and_truncate(message, MODEL_ASSIGNMENT_ERROR_MAX_CHARS))
        .unwrap_or_else(|| "Sidecar 模型分配操作失败".to_owned());
    Err(SerializableError::new(code, message))
}

/// 当前账号可用的 model_key 清单；取不到就是空的。
///
/// 空集合表示授权目录不可用或没有可用项。调用方必须 fail-closed：不得接受任意 key，
/// 也不得回退到历史值或模型列表首项。
///
/// 不是 `#[tauri::command]`：这条清单只有宿主内部的渠道命令要用，前端有自己的
/// DAB 直连。
pub(crate) async fn enabled_model_keys(state: &AppState) -> Vec<String> {
    enabled_model_catalog(state).await.keys
}

/// 同 [`enabled_model_keys`]，直接给 sidecar 端口；恢复推送用它剔掉已下架模型的槽。
pub(crate) async fn enabled_model_keys_at(generation: u64) -> Vec<String> {
    match fetch_model_keys_payload_at(generation).await {
        Some(payload) => catalog_from_payload(&payload).keys,
        None => Vec::new(),
    }
}

/// 可用模型清单 + DAB 原始目录项（sidecar `/model-keys` 的 `data.models`，原样透传）。
///
/// `keys` 的口径与 [`enabled_model_keys`] 完全一致（同一次请求）；`models` 只给终端版
/// `models.list` 整形用，旧 sidecar 没有这个字段时是空的。
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct ModelCatalog {
    pub keys: Vec<String>,
    pub models: Vec<serde_json::Value>,
}

/// 取一次清单；取不到就是空的（同 [`enabled_model_keys`] 的 fail-closed 约定）。
pub(crate) async fn enabled_model_catalog(state: &AppState) -> ModelCatalog {
    match fetch_model_keys_payload(state).await {
        Some(payload) => catalog_from_payload(&payload),
        None => ModelCatalog::default(),
    }
}

/// `{data: {keys: [...], models: [...]}}` → [`ModelCatalog`]；`auto` 与空 key 不进 `keys`。
fn catalog_from_payload(payload: &serde_json::Value) -> ModelCatalog {
    let keys = payload
        .pointer("/data/keys")
        .and_then(serde_json::Value::as_array)
        .map(|keys| {
            keys.iter()
                .filter_map(serde_json::Value::as_str)
                .filter(|key| {
                    let key = key.trim();
                    !key.is_empty() && !key.eq_ignore_ascii_case(AUTO_MODEL_KEY)
                })
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let models = payload
        .pointer("/data/models")
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter(|item| item.is_object())
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    ModelCatalog { keys, models }
}

async fn fetch_model_keys_payload(state: &AppState) -> Option<serde_json::Value> {
    let generation = (*state.sidecar_generation.read().await)?;
    fetch_model_keys_payload_at(generation).await
}

async fn fetch_model_keys_payload_at(generation: u64) -> Option<serde_json::Value> {
    let client = sidecar_http_client(generation, Some(MODEL_KEYS_TIMEOUT_SECS));
    let response = match client.get(sidecar_routes::SETTINGS_MODEL_KEYS).send().await {
        Ok(response) => response,
        Err(error) => {
            tracing::warn!(error = %error, "model key catalog unreachable");
            return None;
        }
    };
    match response.json::<serde_json::Value>().await {
        Ok(payload) => Some(payload),
        Err(error) => {
            tracing::warn!(error = %error, "model key catalog could not be parsed");
            None
        }
    }
}

/// 清单查询的超时：它挂在一条交互路径上（对面正等着 `!model` 的回复）。
const MODEL_KEYS_TIMEOUT_SECS: u64 = 5;
/// 「自动选模型」占位 key：不是真模型，不进可用清单。
const AUTO_MODEL_KEY: &str = "auto";
const MODEL_ASSIGNMENT_ERROR_MAX_CHARS: usize = 512;

/// 写入 sidecar 的 agent 模型分配表。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_model_assignments_update(
    state: State<'_, AppState>,
    assignments: serde_json::Value,
    scope_token: AccountScopeToken,
) -> CommandResult<serde_json::Value> {
    const OP: &str = "agent_model_assignments_update";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    let ctx = crate::host::context().map_err(|_| agent_sidecar_unavailable(OP))?;
    models_core::write_assignments(ctx, &state, &assignments, SettingsInitiator::Desktop)
        .await
        .map_err(|error| command_error(OP, error))
}

/// 宿主存的兜底模型链；还没存过（图形版尚未把前端持久化的那份迁过来）为 `null`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_fallback_models_get(
    state: State<'_, AppState>,
) -> CommandResult<Option<Vec<String>>> {
    const OP: &str = "agent_fallback_models_get";
    models_core::read_fallback(&state.user_root()).map_err(|error| command_error(OP, error))
}

/// 整表替换兜底模型链（宿主规整、落盘，sidecar 就绪就推过去），回写入后的链；改了发
/// `settings_changed(models)`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_fallback_models_set(
    state: State<'_, AppState>,
    models: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<String>> {
    const OP: &str = "agent_fallback_models_set";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    let ctx = crate::host::context().map_err(|_| agent_sidecar_unavailable(OP))?;
    models_core::write_fallback(ctx, &state, &models, SettingsInitiator::Desktop)
        .await
        .map_err(|error| command_error(OP, error))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_payload_keeps_key_filter_and_passes_raw_models_through() {
        let payload = serde_json::json!({"data": {
            "keys": ["m-a", "auto", " ", "m-b"],
            "models": [{"model_key": "m-a", "group": "g"}, "not-an-object"]
        }});
        let catalog = catalog_from_payload(&payload);
        assert_eq!(catalog.keys, vec!["m-a".to_owned(), "m-b".to_owned()]);
        assert_eq!(
            catalog.models,
            vec![serde_json::json!({"model_key": "m-a", "group": "g"})]
        );
        // 旧 sidecar 没有 `models`：只有 keys。
        let old = catalog_from_payload(&serde_json::json!({"data": {"keys": ["m-a"]}}));
        assert_eq!(old.keys, vec!["m-a".to_owned()]);
        assert!(old.models.is_empty());
    }

    #[test]
    fn assignment_envelope_rejects_http_200_business_failure_with_upstream_code() {
        let error = validate_assignment_envelope(serde_json::json!({
            "success": false,
            "code": "MODEL_NOT_ASSIGNED",
            "error": "model is not assigned"
        }))
        .expect_err("business failure must reject the IPC command");
        assert_eq!(error.code, "MODEL_NOT_ASSIGNED");
        assert_eq!(error.message, "model is not assigned");
    }

    #[test]
    fn assignment_envelope_uses_stable_fallback_and_redacts_error_message() {
        let error = validate_assignment_envelope(serde_json::json!({
            "success": false,
            "error": "provider api_key=super-secret rejected"
        }))
        .expect_err("business failure must reject the IPC command");
        assert_eq!(error.code, agent_codes::OP_FAILED);
        assert_eq!(error.message, "provider api_key=[REDACTED] rejected");
    }

    #[test]
    fn assignment_envelope_preserves_success_payload() {
        let payload = serde_json::json!({"success": true, "data": {"slot": "model"}});
        assert_eq!(
            validate_assignment_envelope(payload.clone()).expect("success envelope"),
            payload
        );
    }

    #[test]
    fn assignment_envelope_rejects_malformed_or_missing_success_marker() {
        for payload in [
            serde_json::json!({"data": {"slot": "model"}}),
            serde_json::json!({"success": null}),
            serde_json::json!({"success": "true"}),
            serde_json::Value::Null,
        ] {
            let error = validate_assignment_envelope(payload)
                .expect_err("only an explicit boolean success=true is accepted");
            assert_eq!(error.code, agent_codes::OP_FAILED);
            assert_eq!(error.message, "Sidecar 模型分配响应格式无效");
        }
    }
}
