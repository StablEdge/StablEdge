//! 角色模型指派的落盘副本。
//!
//! sidecar 只在内存里记指派，进程一重启（切账号、崩溃自愈、手动重启）就是空表。
//! 宿主把每次写入成功后 sidecar 回写的指派存进用户库运行时表，sidecar 就绪前再推回去，
//! 这样不依赖任何窗口打开过设置页，渠道等无界面入口也能拿到指派。

use crate::commands::error::SerializableError;
use crate::storage::db::{open_user_db, runtime_get, runtime_set};
use serde_json::{Map, Value};
use std::path::Path;

use super::constants::{agent_codes, sidecar_routes};
use super::helpers::sidecar_http_client;
use super::models::{enabled_model_keys_at, validate_assignment_envelope};

const RUNTIME_KEY_MODEL_ASSIGNMENTS: &str = "agent_model_assignments";
const PUSH_TIMEOUT_SECS: u64 = 5;
/// 与槽位并列的「槽位 → 思考强度档位」表（sidecar `settings_models.EFFORTS_FIELD`）。
const EFFORTS_FIELD: &str = "efforts";
/// 恢复推送的触发来源，只进日志字段。
const RESTORE_TRIGGER_SIDECAR_START: &str = "sidecar_start";
const RESTORE_TRIGGER_CREDENTIAL_SESSION: &str = "credential_session";

/// 信封 `data` 里真正指派了模型的槽位（空串、`auto`、非字符串一律视为未配置），
/// 外加这些槽位上的思考强度；没配模型的槽位档位不生效，不保留。
pub(crate) fn concrete_assignments(payload: &Value) -> Map<String, Value> {
    let Some(data) = payload.get("data").and_then(Value::as_object) else {
        return Map::new();
    };
    let mut slots: Map<String, Value> = data
        .iter()
        .filter_map(|(slot, key)| {
            let key = key.as_str()?.trim();
            (!key.is_empty() && !key.eq_ignore_ascii_case("auto"))
                .then(|| (slot.clone(), Value::String(key.to_owned())))
        })
        .collect();
    let efforts: Map<String, Value> = data
        .get(EFFORTS_FIELD)
        .and_then(Value::as_object)
        .map(|efforts| {
            efforts
                .iter()
                .filter_map(|(slot, effort)| {
                    let effort = effort.as_str()?.trim();
                    (!effort.is_empty() && slots.contains_key(slot))
                        .then(|| (slot.clone(), Value::String(effort.to_owned())))
                })
                .collect()
        })
        .unwrap_or_default();
    if !efforts.is_empty() {
        slots.insert(EFFORTS_FIELD.to_owned(), Value::Object(efforts));
    }
    slots
}

pub(crate) fn stored_assignments(user_root: &Path) -> Result<Map<String, Value>, String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let raw = runtime_get(&conn, RUNTIME_KEY_MODEL_ASSIGNMENTS)
        .map_err(|e| format!("read model assignments: {e}"))?;
    Ok(raw
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .map(|value| concrete_assignments(&serde_json::json!({ "data": value })))
        .unwrap_or_default())
}

/// 以 sidecar 回写的信封为准落盘（整表覆盖：没出现的槽位就是被清掉了）。
pub(crate) fn store_assignments(user_root: &Path, payload: &Value) -> Result<(), String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let snapshot = Value::Object(concrete_assignments(payload)).to_string();
    runtime_set(&conn, RUNTIME_KEY_MODEL_ASSIGNMENTS, &snapshot)
        .map_err(|e| format!("write model assignments: {e}"))
}

fn push_error(step: &str, error: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(
        agent_codes::OP_FAILED,
        format!("push model assignments ({step}): {error}"),
    )
}

/// 只留模型仍在 `listed` 里的槽位（及这些槽位的档位）。
///
/// sidecar 对整表做「全有或全无」的目录校验：落盘副本里只要有一个槽引用了已下架的模型，
/// 整份恢复都会被拒，其余槽也跟着丢。`listed` 为空表示目录不可用，原样返回，由 sidecar
/// fail-closed 拒绝，不在宿主这边猜。落盘副本不改：模型重新上架后下次恢复还能推回去。
fn retain_listed_slots(mut stored: Map<String, Value>, listed: &[String]) -> Map<String, Value> {
    if listed.is_empty() {
        return stored;
    }
    let efforts = stored.remove(EFFORTS_FIELD);
    let before = stored.len();
    stored.retain(|_, key| {
        matches!(key.as_str(), Some(key) if listed.iter().any(|candidate| candidate.trim() == key))
    });
    if stored.len() < before {
        tracing::info!(
            skipped = before - stored.len(),
            "model assignments referencing delisted models skipped on restore"
        );
    }
    if let Some(Value::Object(mut efforts)) = efforts {
        efforts.retain(|slot, _| stored.contains_key(slot));
        if !efforts.is_empty() {
            stored.insert(EFFORTS_FIELD.to_owned(), Value::Object(efforts));
        }
    }
    stored
}

/// 把落盘的指派推给 sidecar；没有可推的返回 `Ok(None)`，推成功返回 sidecar 的回写信封。
///
/// 推之前先按当前目录剔掉引用已下架模型的槽（见 `retain_listed_slots`）。
/// sidecar 拒绝写入时仍是 HTTP 200 + `success:false`（如未登录拿不到目录时的
/// `MODEL_POLICY_UNAVAILABLE`），只看状态码会把整份被拒当成已恢复，所以必须验信封。
pub(crate) async fn push_stored_assignments(
    generation: u64,
    user_root: &Path,
) -> Result<Option<Value>, SerializableError> {
    let stored = stored_assignments(user_root).map_err(|e| push_error("read", e))?;
    if stored.is_empty() {
        return Ok(None);
    }
    let stored = retain_listed_slots(stored, &enabled_model_keys_at(generation).await);
    if stored.is_empty() {
        return Ok(None);
    }
    let payload = sidecar_http_client(generation, Some(PUSH_TIMEOUT_SECS))
        .put(sidecar_routes::SETTINGS_MODELS)
        .json(&Value::Object(stored))
        .send()
        .await
        .map_err(|e| push_error("transport", e))?
        .error_for_status()
        .map_err(|e| push_error("non-2xx", e))?
        .json::<Value>()
        .await
        .map_err(|e| push_error("parse", e))?;
    validate_assignment_envelope(payload).map(Some)
}

/// 推一次并记日志；`trigger` 只用于区分日志来源。失败只降级，不重试。
async fn push_and_log(generation: u64, user_root: &Path, trigger: &str) -> bool {
    match push_stored_assignments(generation, user_root).await {
        Ok(Some(_)) => {
            tracing::info!(trigger, "model assignments restored to sidecar");
            true
        }
        Ok(None) => false,
        Err(error) => {
            tracing::warn!(
                trigger,
                code = %error.code,
                "model assignments could not be restored: {}",
                error.message
            );
            false
        }
    }
}

/// sidecar 刚起来时恢复指派；失败只降级（凭据会话建立后还会再推一次，前端打开设置页时
/// 也会再对一次账）。
pub(crate) async fn restore_on_sidecar_start(generation: u64, user_root: &Path) -> bool {
    push_and_log(generation, user_root, RESTORE_TRIGGER_SIDECAR_START).await
}

/// 凭据会话建立后补推一次：启动时还没登录，sidecar 拿不到模型目录会拒掉整份写入，
/// 用户开机后不打开主窗口时又没有前端补推，指派会一直是空的。每次安装会话只推这一次。
pub(crate) async fn repush_after_credential_session(generation: u64, user_root: &Path) -> bool {
    push_and_log(generation, user_root, RESTORE_TRIGGER_CREDENTIAL_SESSION).await
}

#[cfg(test)]
#[path = "model_assignments_store_tests.rs"]
mod tests;
