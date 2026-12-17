//! Worker 宿主调用的取参（`host_calls`、`kv_host_calls` 共用）。缺参或类型不对一律报
//! `PLUGIN_WORKER_PARAM_REQUIRED:<字段名>`。

use serde_json::Value;

pub(super) fn value_text<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| param_required(key))
}

pub(super) fn value_u64(value: &Value, key: &str) -> Result<u64, String> {
    value
        .get(key)
        .and_then(Value::as_u64)
        .ok_or_else(|| param_required(key))
}

/// 可选的字符串参数：缺省或 `null` 为 `None`，给了但不是字符串算缺参。
pub(super) fn optional_text<'a>(value: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    match value.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text)),
        Some(_) => Err(param_required(key)),
    }
}

pub(super) fn param_required(key: &str) -> String {
    format!("PLUGIN_WORKER_PARAM_REQUIRED:{key}")
}
