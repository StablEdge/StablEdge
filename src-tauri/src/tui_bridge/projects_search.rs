//! `threads.search`：全局搜索对话，调图形版侧栏搜索同一份主体（`thread_search_core`），结果逐字段同图形版。

use serde_json::{json, Value};

use super::names::codes;
use super::{limit_param, params, service_error, text_keys};
use crate::commands::storage::thread_search_core::{self, THREAD_SEARCH_RESULT_LIMIT};
use crate::tui_bridge::protocol::BridgeResult;
use crate::tui_bridge::text::localized;

/// 不给 `limit` 时同图形版：一次取满上限。
const DEFAULT_LIMIT: usize = THREAD_SEARCH_RESULT_LIMIT;

pub(super) async fn search(params: &Value) -> BridgeResult {
    let query = params
        .get(params::QUERY)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if query.is_empty() {
        return Err(localized(
            codes::SEARCH_QUERY_EMPTY,
            text_keys::SEARCH_QUERY_EMPTY,
            &[],
        ));
    }
    let limit = limit_param(params, DEFAULT_LIMIT, THREAD_SEARCH_RESULT_LIMIT);
    let state = crate::host::app_state();
    let hits = thread_search_core::search(state, query, limit)
        .await
        .map_err(service_error)?;
    let limited = hits.len() >= limit;
    Ok(json!({ "hits": hits, "limited": limited }))
}
