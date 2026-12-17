//! `storage.usage` / `storage.locations.get`：存储占用与数据位置（只读）。

use serde_json::{json, Value};

use super::super::manage::to_json;
use crate::commands::storage::admin_core;
use crate::security::user_config::{AI_RUNTIME_BUDGET_MAX_BYTES, AI_RUNTIME_BUDGET_MIN_BYTES};
use crate::settings_core::user_config::fields::{AI_RUNTIME_BUDGET_BYTES, OUTPUT_RETENTION_DAYS};
use crate::settings_core::user_config::{OUTPUT_RETENTION_MAX_DAYS, OUTPUT_RETENTION_MIN_DAYS};
use crate::tui_bridge::protocol::BridgeResult;

/// 回值里额外加的字段名。
const FIELD_LIMITS: &str = "limits";
const FIELD_MIN: &str = "min";
const FIELD_MAX: &str = "max";

/// 两项可调值的取值范围（闭区间），客户端据此提示与预检。
fn limits() -> Value {
    json!({
        OUTPUT_RETENTION_DAYS: {
            FIELD_MIN: OUTPUT_RETENTION_MIN_DAYS,
            FIELD_MAX: OUTPUT_RETENTION_MAX_DAYS,
        },
        AI_RUNTIME_BUDGET_BYTES: {
            FIELD_MIN: AI_RUNTIME_BUDGET_MIN_BYTES,
            FIELD_MAX: AI_RUNTIME_BUDGET_MAX_BYTES,
        },
    })
}

/// 概览（同图形版 `storage_overview`）+ 保留天数、AI 运行预算与它们的范围。
pub(super) async fn usage() -> BridgeResult {
    let state = crate::host::app_state();
    let overview = admin_core::overview(state).await;
    let (retention_days, budget_bytes) = {
        let config = state.user_config.read().await;
        (config.output_retention_days, config.ai_runtime_budget_bytes)
    };
    let mut body = to_json(&overview);
    if let Some(map) = body.as_object_mut() {
        map.insert(OUTPUT_RETENTION_DAYS.to_owned(), retention_days.into());
        map.insert(AI_RUNTIME_BUDGET_BYTES.to_owned(), budget_bytes.into());
        map.insert(FIELD_LIMITS.to_owned(), limits());
    }
    Ok(body)
}

/// 知识库、插件数据、对话目录现在在哪。
pub(super) async fn locations() -> BridgeResult {
    let state = crate::host::app_state();
    Ok(to_json(&admin_core::locations(state).await))
}
