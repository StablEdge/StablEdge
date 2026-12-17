//! 模型与思考强度：列出、给对话选模型/档位、决定这一轮用哪一档。
//!
//! 目录一次请求拿全（[`enabled_model_catalog`]：可用清单 + DAB 原始目录项），整形和判定都在
//! [`super::models_shape`]。档位记在对话的 `meta_json` 里，与图形版新建对话确认卡同一个键，
//! 两边看到的是同一个值。

use serde_json::{json, Value};

use super::models_shape::{
    catalog_items, check_effort, check_model_in, default_effort, offered_efforts,
    resolve_turn_effort,
};
use super::protocol::{codes, optional_str, required_str, BridgeError, BridgeResult};
use super::threads::validate_thread_id;
use super::LOG_TARGET;
use crate::commands::agent::models::{enabled_model_catalog, ModelCatalog};
use crate::commands::storage::channel_threads::ChannelThreads;
use crate::commands::storage::{set_thread_reasoning_effort, thread_reasoning_effort};
use crate::state::AppState;

/// `models.list`：`keys`、`current` 照旧，另带 `items`（整形后的目录）与 `current_effort`。
pub(super) async fn list(params: &Value) -> BridgeResult {
    let state = crate::host::app_state();
    let catalog = enabled_model_catalog(state).await;
    let (current, current_effort) = match optional_str(params, "thread_id") {
        Some(raw) => {
            let thread_id = validate_thread_id(raw)?;
            let current = ChannelThreads::from(state)
                .thread_model_key(thread_id)
                .await
                .unwrap_or(None);
            let remembered = remembered_effort(state, thread_id)
                .await
                .unwrap_or_else(|error| {
                    tracing::warn!(target: LOG_TARGET, code = %error.code, "read thread effort");
                    None
                });
            let effort = effective_effort(&catalog, current.as_deref(), remembered.as_deref());
            (current, effort)
        }
        None => (None, None),
    };
    Ok(json!({
        "keys": catalog.keys,
        "current": current,
        "items": catalog_items(&catalog.keys, &catalog.models),
        "current_effort": current_effort,
    }))
}

/// 对话在这个模型上实际会用的档位；不知道模型时就是记住的那档。
fn effective_effort(
    catalog: &ModelCatalog,
    model: Option<&str>,
    remembered: Option<&str>,
) -> Option<String> {
    match model {
        Some(key) => resolve_turn_effort(
            offered_efforts(&catalog.models, key).as_deref(),
            default_effort(&catalog.models, key).as_deref(),
            remembered,
        ),
        None => remembered.map(str::to_owned),
    }
}

/// `thread.model.set`：换模型，可顺带换档位（档位按新模型的档位表校验）。
pub(super) async fn set_model(params: &Value) -> BridgeResult {
    let thread_id = validate_thread_id(required_str(params, "thread_id")?)?;
    let state = crate::host::app_state();
    let catalog = enabled_model_catalog(state).await;
    let key = check_model_in(&catalog.keys, required_str(params, "model")?)?;
    let wanted = match optional_str(params, "effort") {
        Some(raw) => Some(check_effort(
            offered_efforts(&catalog.models, &key).as_deref(),
            raw,
        )?),
        None => None,
    };
    ChannelThreads::from(state)
        .set_thread_model_key(thread_id, &key)
        .await?;
    let remembered = match wanted {
        Some(effort) => {
            remember_effort(state, thread_id, &effort).await?;
            Some(effort)
        }
        None => remembered_effort(state, thread_id).await?,
    };
    super::thread_sync::notify(Some(thread_id), super::thread_sync::kinds::MODEL);
    let mut result = json!({ "model": key });
    if let Some(effort) = effective_effort(&catalog, Some(key.as_str()), remembered.as_deref()) {
        result["effort"] = Value::from(effort);
    }
    Ok(result)
}

/// 这一轮用哪一档：请求里指定的（校验后记到对话上）> 对话记住的 > 模型默认档。
/// 读不到记住的档位不挡这一轮，按模型默认档跑。
pub(super) async fn turn_effort(
    state: &AppState,
    thread_id: &str,
    model: &str,
    requested: Option<&str>,
) -> Result<Option<String>, BridgeError> {
    let catalog = enabled_model_catalog(state).await;
    let offered = offered_efforts(&catalog.models, model);
    if let Some(raw) = requested {
        let effort = check_effort(offered.as_deref(), raw)?;
        if let Err(error) = remember_effort(state, thread_id, &effort).await {
            tracing::warn!(target: LOG_TARGET, code = %error.code, "remember thread effort");
        }
        return Ok(Some(effort));
    }
    let remembered = remembered_effort(state, thread_id)
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(target: LOG_TARGET, code = %error.code, "read thread effort");
            None
        });
    Ok(effective_effort(
        &catalog,
        Some(model),
        remembered.as_deref(),
    ))
}

fn storage_err(error: rusqlite::Error) -> BridgeError {
    let detail = error.to_string();
    super::text::localized(
        codes::STORAGE_FAILED,
        super::text::keys::STORAGE_FAILED,
        &[("error", &detail)],
    )
}

pub(super) async fn remembered_effort(
    state: &AppState,
    thread_id: &str,
) -> Result<Option<String>, BridgeError> {
    let _guard = state.conversations_index_lock.lock().await;
    let conn = crate::storage::db::open_user_db(&state.user_root()).map_err(storage_err)?;
    thread_reasoning_effort(&conn, thread_id).map_err(storage_err)
}

pub(super) async fn remember_effort(
    state: &AppState,
    thread_id: &str,
    effort: &str,
) -> Result<(), BridgeError> {
    let _guard = state.conversations_index_lock.lock().await;
    let conn = crate::storage::db::open_user_db(&state.user_root()).map_err(storage_err)?;
    set_thread_reasoning_effort(&conn, thread_id, effort).map_err(storage_err)
}
