//! 对话定时的管理面（D7）：`schedules.*`。调 [`crate::commands::thread_schedule_core`]，和图形版
//! 定时面板同一套逻辑。新建照旧走对话（Agent 调网关的定时工具）；到期投递（认领、发送、结算）
//! 不经过桥，归宿主的投递环。

use serde_json::Value;

use super::common::{
    bad_param, count, done, host_error, items, names, optional_bool, optional_i64, require_confirm,
    required_bool, scope_token, string_list, to_json,
};
use crate::commands::thread_schedule_core as core;
use crate::state::AppState;
use crate::tui_bridge::protocol::sync::methods;
use crate::tui_bridge::protocol::{optional_str, required_str, BridgeError, BridgeResult};

/// `schedules.runs` 没给 `limit` 时一页的条数（服务层另有上限钳制）。
pub(super) const DEFAULT_RUNS_LIMIT: u32 = 50;

pub(super) async fn dispatch(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::SCHEDULES_LIST => list(state, params).await,
        methods::SCHEDULES_SET_PAUSED => set_paused(state, params).await,
        methods::SCHEDULES_CANCEL => cancel(state, params).await,
        methods::SCHEDULES_DELETE => delete(state, params).await,
        methods::SCHEDULES_RUNS => runs(state, params).await,
        methods::SCHEDULES_MARK_READ => mark_read(state, params).await,
        other => Err(super::super::unsupported(other)),
    }
}

async fn list(state: &AppState, params: &Value) -> BridgeResult {
    let thread_id = optional_str(params, names::THREAD_ID).map(str::to_owned);
    let include_inactive = optional_bool(params, names::INCLUDE_INACTIVE)?;
    let list = core::list(state, thread_id, include_inactive)
        .await
        .map_err(host_error)?;
    Ok(items(&list))
}

async fn set_paused(state: &AppState, params: &Value) -> BridgeResult {
    let id = required_str(params, names::ID)?.to_owned();
    let paused = required_bool(params, names::PAUSED)?;
    let token = scope_token(state)?;
    let dto = core::set_paused(state, &token, id, paused)
        .await
        .map_err(host_error)?;
    Ok(to_json(&dto))
}

async fn cancel(state: &AppState, params: &Value) -> BridgeResult {
    let id = required_str(params, names::ID)?.to_owned();
    let token = scope_token(state)?;
    core::cancel(state, &token, id).await.map_err(host_error)?;
    Ok(done())
}

async fn delete(state: &AppState, params: &Value) -> BridgeResult {
    let id = required_str(params, names::ID)?.to_owned();
    require_confirm(params)?;
    let token = scope_token(state)?;
    core::delete(state, &token, id).await.map_err(host_error)?;
    Ok(done())
}

/// 分页参数：`limit` 没给用 [`DEFAULT_RUNS_LIMIT`]，负数或超出 u32 算参数错。
pub(super) fn page_limit(params: &Value) -> Result<u32, BridgeError> {
    match optional_i64(params, names::LIMIT)? {
        None => Ok(DEFAULT_RUNS_LIMIT),
        Some(raw) => u32::try_from(raw).map_err(|_| bad_param(names::LIMIT)),
    }
}

async fn runs(state: &AppState, params: &Value) -> BridgeResult {
    let unread_only = optional_bool(params, names::UNREAD_ONLY)?;
    let limit = page_limit(params)?;
    let before = optional_i64(params, names::BEFORE)?;
    let page = core::runs_page(state, unread_only, limit, before)
        .await
        .map_err(host_error)?;
    Ok(to_json(&page))
}

async fn mark_read(state: &AppState, params: &Value) -> BridgeResult {
    let run_ids = string_list(params, names::RUN_IDS)?;
    let token = scope_token(state)?;
    let changed = core::mark_read(state, &token, run_ids)
        .await
        .map_err(host_error)?;
    Ok(count(changed))
}
