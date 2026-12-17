//! 兜底模型链的宿主副本（宿主为准）。
//!
//! sidecar 只在内存里记兜底链（`python/app/api/model_failover_routes.py`）。以前真源是图形版
//! `modelStore` 的前端持久化，终端改不了、无界面入口拿不到；现在宿主把链存进用户库运行时表
//! （键 `agent_fallback_models`，不改表结构），每次写入整表推给 sidecar，sidecar 就绪前再推回去
//! （[`restore_on_sidecar_start`]）。宿主还没存过时 [`stored_fallback_models`] 回 `None`：图形版第一次加载
//! 据此把前端持久化的那份迁过来一次，之后以宿主为准。读写入口见 `settings_core::models`。

use std::path::Path;

use crate::storage::db::{open_user_db, runtime_get, runtime_set};

const RUNTIME_KEY_FALLBACK_MODELS: &str = "agent_fallback_models";
/// 链长上限（sidecar `MAX_FALLBACK_CHAIN_LENGTH`，前端 `model-failover/constants.ts` 同值）。
pub(crate) const MAX_FALLBACK_CHAIN_LENGTH: usize = 10;
/// 「自动选模型」占位 key：不是真模型，不进链。
const AUTO_MODEL_KEY: &str = "auto";
/// 恢复推送的触发来源，只进日志字段。
const RESTORE_TRIGGER_SIDECAR_START: &str = "sidecar_start";

/// 去空、去 `auto`、去重并截断到上限（与前端 `normalizeFallbackModels` 同口径）。
pub(crate) fn normalize(models: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for key in models.iter().map(|key| key.trim()) {
        if key.is_empty() || key.eq_ignore_ascii_case(AUTO_MODEL_KEY) {
            continue;
        }
        if out.iter().any(|seen| seen == key) {
            continue;
        }
        out.push(key.to_owned());
        if out.len() >= MAX_FALLBACK_CHAIN_LENGTH {
            break;
        }
    }
    out
}

/// 宿主存的链；还没存过（图形版尚未迁移）为 `None`。
pub(crate) fn stored_fallback_models(user_root: &Path) -> Result<Option<Vec<String>>, String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let raw = runtime_get(&conn, RUNTIME_KEY_FALLBACK_MODELS)
        .map_err(|e| format!("read fallback models: {e}"))?;
    Ok(raw.map(|raw| {
        let parsed = serde_json::from_str::<Vec<String>>(&raw).unwrap_or_default();
        normalize(&parsed)
    }))
}

/// 整表覆盖落盘（空链也存：表示已迁移、用户清空了）。
pub(crate) fn store_fallback_models(user_root: &Path, models: &[String]) -> Result<(), String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    let snapshot = serde_json::Value::from(models.to_vec()).to_string();
    runtime_set(&conn, RUNTIME_KEY_FALLBACK_MODELS, &snapshot)
        .map_err(|e| format!("write fallback models: {e}"))
}

/// sidecar 刚起来时把宿主存的链推回去；没存过或是空链就不推。失败只降级（图形版打开时还会读宿主）。
pub(crate) async fn restore_on_sidecar_start(generation: u64, user_root: &Path) -> bool {
    let models = match stored_fallback_models(user_root) {
        Ok(Some(models)) if !models.is_empty() => models,
        Ok(_) => return false,
        Err(error) => {
            tracing::warn!(trigger = RESTORE_TRIGGER_SIDECAR_START, %error, "fallback models could not be read");
            return false;
        }
    };
    match crate::settings_core::models::push_fallback(generation, &models).await {
        Ok(_) => {
            tracing::info!(
                trigger = RESTORE_TRIGGER_SIDECAR_START,
                "fallback models restored to sidecar"
            );
            true
        }
        Err(error) => {
            tracing::warn!(
                trigger = RESTORE_TRIGGER_SIDECAR_START,
                ?error,
                "fallback models could not be restored"
            );
            false
        }
    }
}

#[cfg(test)]
#[path = "fallback_models_store_tests.rs"]
mod tests;
