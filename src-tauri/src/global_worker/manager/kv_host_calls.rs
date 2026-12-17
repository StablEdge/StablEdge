//! Worker 的 `host.kv.*`（插件平台 7c-1）：按 Worker 隔离的私有 KV。存取在
//! `plugin::workspace::worker_kv`，这里只取参、判 `storage.kv` 授权（预览按登记判，见
//! `preview_host_calls::permission_granted`）和把错误转成 Worker 错误码。

use serde_json::{json, Value};

use crate::plugin::generated_worker_protocol::methods::{
    HOST_KV_DELETE as KV_DELETE, HOST_KV_GET as KV_GET, HOST_KV_LIST as KV_LIST,
    HOST_KV_SET as KV_SET,
};
use crate::plugin::generated_workspace_protocol::errors as workspace_codes;
use crate::plugin::host_permissions::PERMISSION_STORAGE_KV;
use crate::plugin::workspace::{
    PluginWorkspaceError, WORKER_KV_LIST_DEFAULT_LIMIT, WORKER_KV_LIST_MAX_LIMIT,
};
use crate::plugin_worker::codes::{PLUGIN_WORKER_KV_KEY_INVALID, PLUGIN_WORKER_KV_STORAGE_FAILED};
use crate::plugin_worker::types::WorkerCaller;

use super::extension_host_calls::HOST_METHOD_NOT_ALLOWED;
use super::host_calls::ensure_worker_permission;
use super::host_params::{optional_text, param_required, value_text};
use super::GlobalWorkerManager;

/// `host.kv.*` 整组由 `extension_host_calls` 交给本模块；未登记的后缀在 [`dispatch`] 里按
/// 未开放方法拒绝。
pub(super) const KV_METHOD_PREFIX: &str = "host.kv.";

pub(super) fn dispatch(
    manager: &GlobalWorkerManager,
    caller: &WorkerCaller,
    method: &str,
    params: &Value,
) -> Result<Value, String> {
    if ![KV_GET, KV_SET, KV_DELETE, KV_LIST].contains(&method) {
        return Err(HOST_METHOD_NOT_ALLOWED.to_owned());
    }
    ensure_worker_permission(manager, caller, PERMISSION_STORAGE_KV)?;
    let workspace = manager.workspace();
    let (plugin_id, worker_id) = (caller.plugin_id.as_str(), caller.worker_id.as_str());
    match method {
        KV_GET => {
            let key = value_text(params, "key")?;
            let stored = workspace
                .worker_kv_get(plugin_id, worker_id, key)
                .map_err(kv_error)?;
            let value = match stored {
                Some(raw) => serde_json::from_str(&raw)
                    .map_err(|_| format!("{PLUGIN_WORKER_KV_STORAGE_FAILED}:stored value"))?,
                None => Value::Null,
            };
            Ok(json!({ "value": value }))
        }
        KV_SET => {
            let key = value_text(params, "key")?;
            let value = params.get("value").ok_or_else(|| param_required("value"))?;
            let raw = serde_json::to_string(value).map_err(|_| param_required("value"))?;
            workspace
                .worker_kv_set(plugin_id, worker_id, key, &raw)
                .map_err(kv_error)?;
            Ok(json!({ "stored": true }))
        }
        KV_DELETE => {
            let key = value_text(params, "key")?;
            let deleted = workspace
                .worker_kv_delete(plugin_id, worker_id, key)
                .map_err(kv_error)?;
            Ok(json!({ "deleted": deleted }))
        }
        _ => {
            let prefix = optional_text(params, "prefix")?.unwrap_or_default();
            let cursor = optional_text(params, "cursor")?;
            let page = workspace
                .worker_kv_list(plugin_id, worker_id, prefix, cursor, list_limit(params))
                .map_err(kv_error)?;
            serde_json::to_value(page)
                .map_err(|_| format!("{PLUGIN_WORKER_KV_STORAGE_FAILED}:list"))
        }
    }
}

/// 缺省 [`WORKER_KV_LIST_DEFAULT_LIMIT`]，越界收到 1..=[`WORKER_KV_LIST_MAX_LIMIT`]。
fn list_limit(params: &Value) -> usize {
    params
        .get("limit")
        .and_then(Value::as_u64)
        .map_or(WORKER_KV_LIST_DEFAULT_LIMIT, |limit| {
            usize::try_from(limit).unwrap_or(WORKER_KV_LIST_MAX_LIMIT)
        })
        .clamp(1, WORKER_KV_LIST_MAX_LIMIT)
}

fn kv_error(error: PluginWorkspaceError) -> String {
    let code = match &error {
        PluginWorkspaceError::KvItemTooLarge { .. } => {
            workspace_codes::PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE
        }
        PluginWorkspaceError::KvTotalQuotaExceeded { .. } => {
            workspace_codes::PLUGIN_WORKSPACE_KV_TOTAL_QUOTA_EXCEEDED
        }
        PluginWorkspaceError::UnsafePath => PLUGIN_WORKER_KV_KEY_INVALID,
        _ => PLUGIN_WORKER_KV_STORAGE_FAILED,
    };
    format!("{code}:{error}")
}

#[cfg(test)]
#[path = "kv_host_calls_tests.rs"]
mod tests;
