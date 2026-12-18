use crate::commands::error::CommandResult;
use crate::ipc::constants::events;
use crate::state::{
    next_stream_session_id, ActiveStreamStatus, AppState, RegisterStreamResult, StreamAbortSlot,
};

use super::abort_grace::{e2e_fake_mode_enabled, E2E_ABORT_SIDECAR_GRACE};
use super::constants::{sidecar_routes, sse};
use super::credentials::ensure_credentials_available;
use super::helpers::{
    agent_step_err, emit_abort_done, notify_sidecar_stream_cancel, require_sidecar_agent,
    sidecar_http_client, take_sse_frame,
};
use super::request::SendMessageRequest;
use super::stream_frames::sidecar_http_error_event;
use super::stream_log::{log_stream_end, log_stream_start, StreamEndLog, StreamEndReason};
use super::stream_midround::MidRoundLedger;
use super::stream_quota::{begin_turn_quota, settle_quota_frame};
use super::stream_reclaim::{register_or_reclaim, terminal_eof_deadline, thread_busy_error};
use super::stream_release::{app_idle_announcer, release_and_announce, StreamGuard};
use super::stream_turn::prepare_turn_request;
use super::stream_turn_end::turn_end_reason;
use super::{interrupt::TurnTracker, stop_reason::peek_stop_reason as peek_reason};

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_send_message(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    mut request: SendMessageRequest,
) -> CommandResult<()> {
    let _ = app_handle; // 1c：命令签名不动，app_handle 不再使用，第 2 步删
    agent_send_message_inner(&state, &mut request).await
}

/// 发流主体（不带 tauri 类型）：命令与终端桥共用。每轮请求组装见 `stream_turn`。
pub async fn agent_send_message_inner(
    state: &AppState,
    request: &mut SendMessageRequest,
) -> CommandResult<()> {
    const OP: &str = "agent_send_message";
    prepare_turn_request(state, request).await?;
    let generation = require_sidecar_agent(state, OP).await?;

    let (abort_tx, mut abort_rx) = tokio::sync::watch::channel(false);
    let (completion_tx, _completion_rx_owner) = tokio::sync::watch::channel(false);
    let session_id = next_stream_session_id();
    let thread_key = request.thread_id.clone();
    let announce = app_idle_announcer();
    let liveness = std::sync::Arc::new(crate::state::StreamLiveness::default());
    let slot = StreamAbortSlot {
        session_id,
        tx: abort_tx,
        completion_rx: completion_tx.subscribe(),
        generation,
        thread_id: request.thread_id.clone(),
        stream_id: request.stream_id.clone(),
        assistant_turn_id: request
            .assistant_turn_id
            .clone()
            .unwrap_or_else(|| request.stream_id.clone()),
        status: ActiveStreamStatus::Streaming,
        liveness: liveness.clone(),
    };
    // 撞上同对话旧槽时先判活：僵尸槽回收后重注册一次，旧流真活着才拒收（Q-286-3）。
    match register_or_reclaim(&state.stream_abort, slot, &announce).await {
        // 终端跟随：一轮开始，并记下这一轮实际用的模型 / 档位（图形版、手机切模型只在这里让宿主知道）。
        RegisterStreamResult::Registered => crate::tui_bridge::remember_turn_model(
            &request.thread_id,
            request.model_key.as_deref(),
            request.reasoning_effort.as_deref(),
        ),
        RegisterStreamResult::CancelledBeforeRegistration => {
            emit_abort_done(&request.stream_id, &request.thread_id);
            let (thread_id, stream_id) = (&request.thread_id, &request.stream_id);
            log_stream_end(thread_id, stream_id, StreamEndReason::Aborted);
            return Ok(());
        }
        RegisterStreamResult::ThreadBusy(active) => return Err(thread_busy_error(&active)),
    }

    // 账本撞锁用尽返回可重试的 `QUOTA_LEDGER_BUSY`，前端自动重发一次（见 stream_quota）。
    let quota = begin_turn_quota(state, request.quota_request_id.as_deref()).await;
    let quota_request_id = match quota {
        Ok(id) => id,
        Err(error) => {
            release_and_announce(&state.stream_abort, &thread_key, session_id, &announce).await;
            let _ = completion_tx.send(true);
            return Err(error);
        }
    };

    let guard = StreamGuard::new(
        state.stream_abort.clone(),
        session_id,
        thread_key.clone(),
        completion_tx.clone(),
        announce.clone(),
    );
    // Q319：正常收尾时带真实结局通知本轮调用过的插件 Worker；没走到收尾时 Drop 按 error 兆底。
    let turn_end = super::turn_registry::desktop_turn_end(state, request).await;
    let (mut tracker, interrupt) = TurnTracker::start_serialized(
        state.user_root(),
        &request.thread_id,
        request
            .assistant_turn_id
            .as_deref()
            .unwrap_or(&request.stream_id),
        &request.stream_id,
        request.history_tail_turn_id.as_deref(),
    )
    .await;
    request.interrupt = interrupt;
    let mut end_log = StreamEndLog::default();

    // 注册后到发出请求前，sidecar 尚不知道这条流，必须由宿主发中止帧。
    macro_rules! check_abort {
        ($rx:expr) => {
            if *$rx.borrow() {
                emit_abort_done(&request.stream_id, &request.thread_id);
                return Ok(());
            }
        };
    }
    let result: CommandResult<()> = async {
        let preflight = super::credentials::preflight_or_abort(
            &mut abort_rx,
            ensure_credentials_available(state),
            || emit_abort_done(&request.stream_id, &request.thread_id),
        )
        .await;
        // None 已发出中止帧；其余结果在发流前再检查一次，以覆盖凭据返回瞬间的取消。
        let Some(ready) = preflight else { return Ok(()) };
        check_abort!(abort_rx);
        ready.map_err(|e| agent_step_err(OP, "ensure_credentials", e))?;

        log_stream_start(generation, &request.thread_id, &request.stream_id);

        let client = sidecar_http_client(generation, None);
        let sidecar_payload = request.sidecar_payload(quota_request_id.clone())?;
        let send_future = client
            .post(sidecar_routes::AGENT_STREAM)
            .json(&sidecar_payload)
            .send();

        let resp = tokio::select! {
            res = send_future => {
                res.map_err(|e| {
                    tracker.note_network_failure(&e.to_string());
                    agent_step_err(OP, "request", e)
                })?
            }
            _ = abort_rx.changed() => {
                notify_sidecar_stream_cancel(generation, &request.thread_id, &request.stream_id)
                    .await;
                emit_abort_done(&request.stream_id, &request.thread_id);
                return Ok(());
            }
        };

        if !resp.status().is_success() {
            let status = resp.status().as_u16();
            let body = resp
                .bytes()
                .await
                .map_err(|e| agent_step_err(OP, "error_body", e))?;
            let event =
                sidecar_http_error_event(status, &body, &request.stream_id, &request.thread_id);
            tracker.observe(&event);
            end_log.observe(&event);
            let _ = crate::host::emit(events::AGENT_STREAM, &event);
            return Ok(());
        }

        let mut stream = resp.bytes_stream();
        use futures_util::StreamExt;
        // 按字节缓冲：块边界会劈开多字节字符，逐块解码会把它变成 U+FFFD。
        let mut buffer: Vec<u8> = Vec::new();
        let mut done_emitted = false;
        let mut stream_error: Option<String> = None;
        let mut midround = MidRoundLedger::new(&request.stream_id, &request.thread_id);

        let e2e_mode = e2e_fake_mode_enabled();
        let mut aborting = false;
        let mut abort_deadline: Option<tokio::time::Instant> = None;

        loop {
            // `abort_deadline`：E2E 中止宽限，或终结帧后等 EOF 的限时；`Instant` 是 `Copy`，
            // 复制成 snapshot 让 async block 不借用外层变量，分支里才能改写它。
            let deadline_snapshot = abort_deadline;
            let timeout_branch = async move {
                match deadline_snapshot {
                    Some(d) => tokio::time::sleep_until(d).await,
                    None => std::future::pending::<()>().await,
                }
            };
            tokio::pin!(timeout_branch);

            tokio::select! {
                chunk = stream.next() => {
                    match chunk {
                        Some(Ok(bytes)) => {
                            liveness.note_frame();
                            buffer.extend_from_slice(&bytes);

                            while let Some(line) = take_sse_frame(&mut buffer) {
                                if let Some(data) = line.strip_prefix(sse::DATA_PREFIX) {
                                    if let Ok(event) = serde_json::from_str::<serde_json::Value>(data) {
                                        if settle_quota_frame(state, &quota_request_id, &event) {
                                            continue;
                                        }
                                        let (event, terminal) = midround.forward(event);
                                        if terminal {
                                            done_emitted = true;
                                            liveness.note_terminal();
                                            abort_deadline.get_or_insert_with(terminal_eof_deadline);
                                        }
                                        tracker.observe(&event);
                                        end_log.observe(&event);
                                        let _ = crate::host::emit(events::AGENT_STREAM, &event);
                                    }
                                }
                            }
                            // E2E：abort 已发起 + 终结帧已转发 → 尽早 break 释放 slot。
                            if aborting && done_emitted {
                                break;
                            }
                        }
                        Some(Err(e)) => {
                            let message = format!("agent_send_message.stream_read: {e}");
                            tracing::warn!("{}", message);
                            stream_error = Some(message);
                            break;
                        }
                        None => {
                            if !done_emitted {
                                stream_error = Some(
                                    "agent_send_message.stream_eof: stream ended without done/error event"
                                        .to_string(),
                                );
                            }
                            break;
                        }
                    }
                }
                _ = abort_rx.changed(), if !aborting => {
                    if *abort_rx.borrow() {
                        tracing::info!(reason = peek_reason(&request.stream_id), "Stream aborted");
                        notify_sidecar_stream_cancel(
                            generation,
                            &request.thread_id,
                            &request.stream_id,
                        )
                        .await;
                        if e2e_mode {
                            // 不 synth、不 break：让 sidecar fake 的
                            // `e2e_fake_sidecar=true` 帧自然走 chunk 分支转发；
                            // 宽限超时由 timeout_branch 兜底。
                            aborting = true;
                            abort_deadline = Some(
                                tokio::time::Instant::now() + E2E_ABORT_SIDECAR_GRACE,
                            );
                        } else {
                            done_emitted = true;
                            midround.emit_abort_done(state).await;
                            break;
                        }
                    }
                }
                // 终结帧已转发：限时到了 sidecar 还不断开就不再等（正式环境也一样）。
                _ = &mut timeout_branch, if deadline_snapshot.is_some() => {
                    if !done_emitted {
                        tracing::warn!(
                            "E2E abort sidecar grace expired after {}ms — synthesizing fallback aborted done",
                            E2E_ABORT_SIDECAR_GRACE.as_millis(),
                        );
                        done_emitted = true;
                        midround.emit_abort_done(state).await;
                    }
                    break;
                }
            }
        }

        if let Some(message) = &stream_error {
            tracker.note_network_failure(message);
        }
        if !done_emitted {
            let message = stream_error
                .as_deref()
                .unwrap_or("agent_send_message.stream_unknown: stream ended without terminal event");
            tracing::warn!("Stream ended without done/error event — sending fallback error: {message}");
            midround.emit_stream_error(state, message).await;
        }

        Ok(())
    }
    .await;
    // 跨对话插话：这条流上没送达的信释放回队列（送达的已在转发送达帧 / 收尾账本时结算）。
    crate::peer::steer::stream_ended(&request.stream_id);

    // 插入的消息得读到这一轮的结局：先占对话级记录门禁再注销流，下一轮读记录前等这一轮落库。
    let host_aborted = *abort_rx.borrow();
    end_log.finish(&request.thread_id, &request.stream_id, host_aborted);
    turn_end.fire(turn_end_reason(end_log.reason(host_aborted)));
    let registry = state.stream_abort.clone();
    let release = async move {
        release_and_announce(&registry, &thread_key, session_id, &announce).await;
    };
    let error = result.as_ref().err().map(ToString::to_string);
    tracker
        .finish_then_release(host_aborted, error, release, completion_tx)
        .await;
    guard.complete();

    result
}

#[cfg(test)]
#[path = "stream_tests.rs"]
mod stream_tests;
