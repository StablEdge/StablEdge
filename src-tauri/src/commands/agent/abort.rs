//! `agent_abort_stream` 命令：按 `stream_id` 精确（或全量）请求取消并等待清理确认。
//!
//! 命中槽位后先标记 `cancelling`，再广播 abort、补发 `/agent/cancel`，并等待
//! 对应 send task 的 completion 信号。未命中指定 stream 时写入一次性 tombstone，
//! 关闭 Stop 早于注册的竞态窗口。

use crate::commands::error::CommandResult;
#[cfg(feature = "gui")]
use crate::state::ActiveStreamView;
use crate::state::{AppState, StreamAbortSlot, StreamRegistry};
use serde::{Deserialize, Serialize};
#[cfg(feature = "gui")]
use tauri::State;
use tokio::sync::RwLock;

use super::constants::defaults;
#[cfg(feature = "gui")]
use super::constants::sidecar_routes;
use super::helpers::notify_sidecar_stream_cancel;
#[cfg(feature = "gui")]
use super::helpers::{agent_step_err, require_sidecar_agent, sidecar_http_client};
use super::interrupt::{note_stop_reason, StopReason};

/// 广播 abort、通知 sidecar，并等待 send task 完成最终清理。
///
/// 记一条脱敏耗时日志（0003：退出登录 / 切账号卡死排查），只有毫秒数与是否完成。
pub(crate) async fn abort_slot(slot: StreamAbortSlot) -> bool {
    let started = std::time::Instant::now();
    let completed = abort_and_wait(slot).await;
    crate::state::switch_timing::log_abort_slot(started, completed);
    completed
}

async fn abort_and_wait(mut slot: StreamAbortSlot) -> bool {
    let _ = slot.tx.send(true);
    notify_sidecar_stream_cancel(slot.generation, &slot.thread_id, &slot.stream_id).await;
    if *slot.completion_rx.borrow() {
        return true;
    }
    matches!(
        tokio::time::timeout(
            std::time::Duration::from_secs(defaults::ABORT_COMPLETION_WAIT_SECS),
            slot.completion_rx.changed()
        )
        .await,
        Ok(Ok(())) | Ok(Err(_))
    )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum AbortFinalState {
    CancellationRequested,
    Cancelled,
    CancelPendingRegistration,
    NoActiveStreams,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, specta::Type)]
pub struct AbortStreamResult {
    pub found: bool,
    pub accepted: bool,
    pub final_state: AbortFinalState,
}

/// 向 agent 流发送 abort 信号并返回结构化受理/最终状态。
///
/// - `stream_id = Some(id)`：仅取消该 `stream_id` 对应的流（其余在途流不受
///   影响）；该 id 尚未注册时建立 cancel tombstone。
/// - `stream_id = None`：取消全部在途流（用于"全部停止"/ 退出兜底）。
/// - `reason`：写进被停那一轮的中断记录，缺省按用户点了停止处理。
///
/// 命中后槽位保持 `cancelling`，直到 `agent_send_message` 同步清理，确保
/// thread 互斥不会在后台任务真正结束前提前释放。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_abort_stream(
    state: State<'_, AppState>,
    stream_id: Option<String>,
    reason: Option<StopReason>,
) -> CommandResult<AbortStreamResult> {
    agent_abort_stream_inner(&state, stream_id, reason).await
}

/// [`agent_abort_stream`] 的主体（不带 tauri 类型，终端桥直接调）。
pub async fn agent_abort_stream_inner(
    state: &AppState,
    stream_id: Option<String>,
    reason: Option<StopReason>,
) -> CommandResult<AbortStreamResult> {
    Ok(abort_streams(&state.stream_abort, stream_id, reason).await)
}

/// 只碰流登记表的邨分（单测可直接给一张空表）。
pub(super) async fn abort_streams(
    registry: &RwLock<StreamRegistry>,
    stream_id: Option<String>,
    reason: Option<StopReason>,
) -> AbortStreamResult {
    let target = stream_id.clone();
    let slots: Vec<StreamAbortSlot> = {
        let mut handle = registry.write().await;
        match stream_id {
            Some(id) => handle.cancel_by_stream(&id).into_iter().collect(),
            None => handle.cancel_all(),
        }
    };
    // 取消链路可观测：记录命中的 slot 数与目标 stream（无业务正文）。命中 0
    // 通常意味着流已自然结束或前端 stream_id 与 Host 注册时机错位。
    tracing::info!(
        target: "stabledge::agent_abort",
        op = "agent_abort_stream",
        stream_id = target.as_deref().unwrap_or("<all>"),
        slot_hits = slots.len(),
        "agent abort requested"
    );
    let found = !slots.is_empty();
    let mut completed = true;
    for slot in slots {
        note_stop_reason(&slot.stream_id, reason.unwrap_or(StopReason::UserStop));
        completed &= abort_slot(slot).await;
    }
    AbortStreamResult {
        found,
        accepted: true,
        final_state: if found && completed {
            AbortFinalState::Cancelled
        } else if found {
            AbortFinalState::CancellationRequested
        } else if target.is_some() {
            AbortFinalState::CancelPendingRegistration
        } else {
            AbortFinalState::NoActiveStreams
        },
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SubagentCancelState {
    Cancelled,
    NotRunning,
}

#[derive(Deserialize)]
struct SubagentCancelData {
    state: SubagentCancelState,
}

#[derive(Deserialize)]
struct SubagentCancelResponse {
    data: SubagentCancelData,
}

/// 单独中止主对话 `thread_id` 下正在运行的某个子任务（`worker_id` = 该次
/// `subagent_tool` 调用的 tool_call_id）。主对话流不受影响，子任务以"已中止"
/// 结果交还主 agent。子任务已结束时返回 `not_running`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_cancel_subagent(
    state: State<'_, AppState>,
    thread_id: String,
    worker_id: String,
) -> CommandResult<SubagentCancelState> {
    const OP: &str = "agent_cancel_subagent";
    let generation = require_sidecar_agent(&state, OP).await?;
    tracing::info!(
        target: "stabledge::agent_abort",
        op = OP,
        worker_id = %worker_id,
        "subagent cancel requested"
    );
    let resp = sidecar_http_client(generation, Some(defaults::STREAM_CANCEL_TIMEOUT_SECS))
        .host_internal()
        .post(sidecar_routes::AGENT_CANCEL_SUBAGENT)
        .json(&serde_json::json!({ "thread_id": thread_id, "worker_id": worker_id }))
        .send()
        .await
        .map_err(|e| agent_step_err(OP, "request", e))?
        .error_for_status()
        .map_err(|e| agent_step_err(OP, "status", e))?
        .json::<SubagentCancelResponse>()
        .await
        .map_err(|e| agent_step_err(OP, "parse", e))?;
    Ok(resp.data.state)
}

/// 返回 Host 当前仍权威持有的流；用于 WebView 初始化/重载恢复最小 streaming 状态。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_active_streams(
    state: State<'_, AppState>,
) -> CommandResult<Vec<ActiveStreamView>> {
    Ok(state.stream_abort.read().await.active_streams())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 1c：`agent_abort_stream_inner` 的登记表部分——空表时指定流留墓碑、不指定即无流可停。
    #[tokio::test]
    async fn abort_on_empty_registry_reports_pending_or_nothing_to_stop() {
        let registry = RwLock::new(StreamRegistry::default());
        let one = abort_streams(&registry, Some("stream-1".to_owned()), None).await;
        assert!(!one.found && one.accepted);
        assert_eq!(one.final_state, AbortFinalState::CancelPendingRegistration);
        let all = abort_streams(&registry, None, Some(StopReason::UserStop)).await;
        assert!(!all.found && all.accepted);
        assert_eq!(all.final_state, AbortFinalState::NoActiveStreams);
    }
}
