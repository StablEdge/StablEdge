//! 后台子代理：`agent_workers_poll` / `agent_workers_claim` / `agent_workers_settle`，
//! 取消后台压缩 `agent_workers_cancel_compaction`，以及用户对话 `agent_workers_steer` / `agent_workers_message`。
//!
//! 派出后台子代理的那一轮结束后，它的过程事件不再走 `agent_stream`，前端用 poll 按游标
//! 拉取并接回原来的子代理卡片；做完的结论在主 agent 没有轮次可插入时由前端 claim，再用
//! claim 到的正文唤醒新的一轮。claim 只是租约：唤醒消息落库后 settle(delivered=true)
//! 确认，发不出去时 settle(delivered=false) 释放，结论不会因认领后发送失败而丢掉。
//! 三者都只转发到 sidecar，不落库。
//!
//! 渠道（无人值守）轮次没有前端会话，由宿主自己走同一对接口唤醒（见
//! `crate::channel::background_wake`）。
//!
//! 用户在子代理标签页里说话：`agent_workers_steer`（运行中插话）/ `agent_workers_message`
//! （已交付实例上续一轮），同样只转发到 sidecar；结果里的 `error.code` 见 docs/error-codes.md §9。

use crate::commands::error::CommandResult;
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

use super::constants::sidecar_routes;
use super::helpers::{agent_step_err, require_sidecar_agent, sidecar_http_client};

/// sidecar 长轮询最多挂 25s；HTTP 超时留出余量。
const WORKERS_POLL_TIMEOUT_SECS: u64 = 35;
const WORKERS_CLAIM_TIMEOUT_SECS: u64 = 10;
const WORKERS_SETTLE_TIMEOUT_SECS: u64 = 10;
const WORKERS_DIALOG_TIMEOUT_SECS: u64 = 15;

pub(super) async fn post_sidecar(
    state: &AppState,
    op: &'static str,
    path: &str,
    timeout_secs: u64,
    body: serde_json::Value,
) -> CommandResult<serde_json::Value> {
    let generation = require_sidecar_agent(state, op).await?;
    let mut resp = sidecar_http_client(generation, Some(timeout_secs))
        .host_internal()
        .post(path)
        .json(&body)
        .send()
        .await
        .map_err(|e| agent_step_err(op, "request", e))?
        .error_for_status()
        .map_err(|e| agent_step_err(op, "status", e))?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| agent_step_err(op, "parse", e))?;
    Ok(resp
        .get_mut("data")
        .map(serde_json::Value::take)
        .unwrap_or(serde_json::Value::Null))
}

pub(crate) async fn poll_background_workers(
    state: &AppState,
    thread_id: &str,
    cursor: u64,
    wait_ms: u32,
) -> CommandResult<serde_json::Value> {
    post_sidecar(
        state,
        "agent_workers_poll",
        sidecar_routes::AGENT_WORKERS_POLL,
        WORKERS_POLL_TIMEOUT_SECS,
        serde_json::json!({ "thread_id": thread_id, "cursor": cursor, "wait_ms": wait_ms }),
    )
    .await
}

/// 认领会唤醒新一轮的结论（不含由前端改写历史的压缩结果）；渠道回路只用这个。
pub(crate) async fn claim_background_workers(
    state: &AppState,
    thread_id: &str,
) -> CommandResult<serde_json::Value> {
    claim_background_workers_of_kind(state, thread_id, None).await
}

async fn claim_background_workers_of_kind(
    state: &AppState,
    thread_id: &str,
    kind: Option<&str>,
) -> CommandResult<serde_json::Value> {
    post_sidecar(
        state,
        "agent_workers_claim",
        sidecar_routes::AGENT_WORKERS_CLAIM,
        WORKERS_CLAIM_TIMEOUT_SECS,
        serde_json::json!({ "thread_id": thread_id, "kind": kind }),
    )
    .await
}

pub(crate) async fn settle_background_workers(
    state: &AppState,
    thread_id: &str,
    claim_id: &str,
    delivered: bool,
) -> CommandResult<serde_json::Value> {
    settle_background_workers_with(state, thread_id, claim_id, delivered, false).await
}

async fn settle_background_workers_with(
    state: &AppState,
    thread_id: &str,
    claim_id: &str,
    delivered: bool,
    discard: bool,
) -> CommandResult<serde_json::Value> {
    post_sidecar(
        state,
        "agent_workers_settle",
        sidecar_routes::AGENT_WORKERS_SETTLE,
        WORKERS_SETTLE_TIMEOUT_SECS,
        serde_json::json!({
            "thread_id": thread_id,
            "claim_id": claim_id,
            "delivered": delivered,
            "discard": discard,
        }),
    )
    .await
}

/// 拉取 `thread_id` 下后台子代理在 `cursor` 之后的事件与运行状态；没有新内容时最多
/// 挂起 `wait_ms`（sidecar 侧封顶 25s）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_workers_poll(
    state: State<'_, AppState>,
    thread_id: String,
    cursor: u32,
    wait_ms: u32,
) -> CommandResult<serde_json::Value> {
    poll_background_workers(&state, &thread_id, u64::from(cursor), wait_ms).await
}

/// 认领 `thread_id` 下已做完、尚未送达主 agent 的后台结论；返回 `{claim_id, results, content}`，
/// `content` 是唤醒新一轮时发给主 agent 的正文，`claim_id` 用于随后的 settle。
/// `kind` 为 `compaction` 时只认领轮后完成的压缩结果（`results[].payload`，`content` 为空）；
/// 缺省只认领会唤醒新一轮的结论。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_workers_claim(
    state: State<'_, AppState>,
    thread_id: String,
    kind: Option<String>,
) -> CommandResult<serde_json::Value> {
    claim_background_workers_of_kind(&state, &thread_id, kind.as_deref()).await
}

/// 结算一次认领：`delivered=true` 表示唤醒消息已落库，结论不再送达；`false` 释放认领，
/// 结论回到待送达；`discard=true` 作废（如压缩结果校验不过），不再送达。
/// 返回 `{settled}`（生效的结论数，迟到的结算为 0）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_workers_settle(
    state: State<'_, AppState>,
    thread_id: String,
    claim_id: String,
    delivered: bool,
    discard: Option<bool>,
) -> CommandResult<serde_json::Value> {
    settle_background_workers_with(
        &state,
        &thread_id,
        &claim_id,
        delivered,
        discard.unwrap_or(false),
    )
    .await
}

/// 用户在提示条上取消后台压缩：流内在途、轮后在跑、做完待认领的任务都作废。
/// 返回 `{cancelled}`；任务已换入、已送达或不存在时为 `false`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_workers_cancel_compaction(
    state: State<'_, AppState>,
    thread_id: String,
    compaction_id: String,
) -> CommandResult<serde_json::Value> {
    post_sidecar(
        &state,
        "agent_workers_cancel_compaction",
        sidecar_routes::AGENT_WORKERS_CANCEL_COMPACTION,
        WORKERS_SETTLE_TIMEOUT_SECS,
        serde_json::json!({ "thread_id": thread_id, "compaction_id": compaction_id }),
    )
    .await
}

async fn post_dialog(
    state: &AppState,
    op: &'static str,
    path: &str,
    thread_id: &str,
    worker_id: &str,
    message: &str,
) -> CommandResult<serde_json::Value> {
    post_sidecar(
        state,
        op,
        path,
        WORKERS_DIALOG_TIMEOUT_SECS,
        serde_json::json!({ "thread_id": thread_id, "worker_id": worker_id, "message": message }),
    )
    .await
}

/// 用户在子代理标签页里给运行中的子代理插话。`thread_id` 是主对话，`worker_id` 可以是
/// 任一轮的 worker 或子代理实例线程。返回 `{ok, outcome}` 或 `{error: {code, message}}`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_workers_steer(
    state: State<'_, AppState>,
    thread_id: String,
    worker_id: String,
    message: String,
) -> CommandResult<serde_json::Value> {
    post_dialog(
        &state,
        "agent_workers_steer",
        sidecar_routes::AGENT_WORKERS_STEER,
        &thread_id,
        &worker_id,
        &message,
    )
    .await
}

/// 用户在子代理标签页里追问已交付的子代理：在同一实例上后台续一轮，做完不唤醒主 Agent。
/// 返回 `{ok, outcome, worker_id}`（新一轮的 worker）或 `{error: {code, message}}`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_workers_message(
    state: State<'_, AppState>,
    thread_id: String,
    worker_id: String,
    message: String,
) -> CommandResult<serde_json::Value> {
    post_dialog(
        &state,
        "agent_workers_message",
        sidecar_routes::AGENT_WORKERS_MESSAGE,
        &thread_id,
        &worker_id,
        &message,
    )
    .await
}
