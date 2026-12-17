//! 主对话运行中插话：`agent_thread_steer`（排队消息 ↑ 不打断当前生成）。
//!
//! 只转发到 sidecar `POST /api/v1/agent/steer`，不落库：插话被主图在工具 → 思考之间取走时，
//! sidecar 经 `agent_stream` 发 `user_steer_applied`，前端再写插话段。`probe=true` 只查不投，
//! 用于断流后确认某条插话是否已被注入（以 sidecar 为准，不重发）。

use crate::commands::error::CommandResult;
use crate::state::AppState;
#[cfg(feature = "gui")]
use tauri::State;

use super::constants::{defaults, sidecar_routes};
use super::workers::post_sidecar;

/// 把一条插话投进 `thread_id` 正在进行的主流，或（`probe=true`）查询它是否已被注入。
/// 返回 `{accepted, outcome}`；已注入时另带 `already_applied`、`steer_id`、`content`、
/// `model_content`、`definition_state`。流已结束时 `accepted=false`，前端按普通排队消息发。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_thread_steer(
    state: State<'_, AppState>,
    thread_id: String,
    steer_id: String,
    text: String,
    probe: Option<bool>,
) -> CommandResult<serde_json::Value> {
    post_sidecar(
        &state,
        "agent_thread_steer",
        sidecar_routes::AGENT_STEER,
        defaults::USER_STEER_HTTP_TIMEOUT_SECS,
        serde_json::json!({
            "thread_id": thread_id,
            "steer_id": steer_id,
            "text": text,
            "probe": probe.unwrap_or(false),
        }),
    )
    .await
}

/// 跨对话插话（`crate::peer::steer`）：把宿主渲染好的来信以 `kind="peer"` 投进同一个收件箱。
/// 不是 Tauri 命令，只供网关路由在宿主内调用。
pub(crate) async fn post_peer_steer(
    state: &AppState,
    body: serde_json::Value,
) -> CommandResult<serde_json::Value> {
    post_sidecar(
        state,
        "peer_steer",
        sidecar_routes::AGENT_STEER,
        defaults::USER_STEER_HTTP_TIMEOUT_SECS,
        body,
    )
    .await
}
