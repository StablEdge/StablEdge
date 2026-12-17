//! 壳页命令的流程：每帧轮询（move）与信号（cancel / release）。
//! 帧读取、会话槽与向主窗口投信号在 [`super::flow`]；宿主代发的落点在 [`super::relay_hook`]。

use std::time::Instant;

#[cfg(feature = "gui")]
use tauri::{AppHandle, Window};

use super::flow::{emit_cancel, emit_signal, fault_error, read_frame, slot};
use super::session::{should_emit_move, DragSession, SessionKey};
use super::types::{
    PluginChipDragPollRequest, PluginChipDragPollResult, PluginChipDragSignal,
    PluginChipDragSignalRequest, PluginChipDragSignalResult, PluginChipDragWindowSignalKind,
};
use super::{
    auth, drop_inserted, drop_params, errors, is_token, judge_release, settled_elsewhere,
    with_host_point, ReleaseVerdict, CHIP_DRAG_MAX_DURATION, MOVE_MIN_INTERVAL, REASON_FORGED_END,
    REASON_MAX_CHARS, REASON_POINTER_UNAVAILABLE, REASON_RELAY_UNAVAILABLE,
    REASON_RELEASED_OUTSIDE,
};
use crate::commands::error::SerializableError;

/// `plugin_chip_drag_poll`：壳页每帧一次。光标在主窗口内时按帧节流投 `move`；离开补投一次 `None`。
pub(crate) fn poll(
    app: &AppHandle,
    caller: &Window,
    request: PluginChipDragPollRequest,
) -> Result<PluginChipDragPollResult, SerializableError> {
    let label = caller.label();
    auth::caller_plugin(label, &request.instance_id)?;
    let key = SessionKey {
        caller_label: label,
        instance_id: &request.instance_id,
        drag_id: &request.drag_id,
    };
    let now = Instant::now();
    let frame = match read_frame(app, Some(caller)) {
        Ok(frame) => frame,
        Err(error) => {
            if let Ok(session) = slot().finish(key, now, CHIP_DRAG_MAX_DURATION) {
                emit_cancel(app, &session, REASON_POINTER_UNAVAILABLE);
            }
            return Err(error);
        }
    };
    let over_main = frame.main_point.is_some();
    let pending_move = {
        let mut guard = slot();
        let session = guard
            .check(key, now, CHIP_DRAG_MAX_DURATION)
            .map_err(|fault| fault_error(app, fault))?;
        should_emit_move(session, over_main, now, MOVE_MIN_INTERVAL).then(|| session.clone())
    };
    if let Some(session) = pending_move {
        emit_signal(
            app,
            &session,
            PluginChipDragWindowSignalKind::Move,
            frame.main_point,
            None,
        );
    }
    Ok(PluginChipDragPollResult {
        over_self: frame.self_point,
        over_main,
        primary_down: frame.primary_down,
        escape_down: frame.escape_down,
    })
}

/// `plugin_chip_drag_signal`：取消，或壳页报「主键松开了」由宿主落下。
/// 会话已结束（被插件 end、另一信号或超时抢先）时 `delivered: false`，不报错。
/// release 要等主窗口对代发 end 的应答，把是否已插入放进 `inserted`（壳页据此完成 `startChipDrag`）。
/// 会话锁只在 `finish` 那一句里持有，不跨 await。
pub(crate) async fn signal(
    app: &AppHandle,
    caller: &Window,
    request: PluginChipDragSignalRequest,
) -> Result<PluginChipDragSignalResult, SerializableError> {
    let label = caller.label();
    auth::caller_plugin(label, &request.instance_id)?;
    let key = SessionKey {
        caller_label: label,
        instance_id: &request.instance_id,
        drag_id: &request.drag_id,
    };
    let reason = request
        .reason
        .as_deref()
        .filter(|reason| is_token(reason, REASON_MAX_CHARS));
    // 谁先结束会话算谁：后到的信号拿不到会话，回 `delivered: false`。
    let finished = slot().finish(key, Instant::now(), CHIP_DRAG_MAX_DURATION);
    let session = match finished {
        Ok(session) => session,
        Err(fault) if settled_elsewhere(&fault) => {
            let _ = fault_error(app, fault);
            return Ok(PluginChipDragSignalResult {
                delivered: false,
                inserted: false,
            });
        }
        Err(_) => return Err(errors::session_mismatch("caller or drag_id")),
    };
    let inserted = match request.signal {
        PluginChipDragSignal::Cancel => {
            let kind = PluginChipDragWindowSignalKind::Cancel;
            emit_signal(app, &session, kind, None, reason);
            false
        }
        PluginChipDragSignal::Release => release(app, caller, &session).await?,
    };
    Ok(PluginChipDragSignalResult {
        delivered: true,
        inserted,
    })
}

/// 壳页报松手：宿主再读一次主键与光标，只按自己读到的落点处理。会话已由调用方结束。
/// 返回主窗口是否已插入；松手在主窗口外为 `false`。
async fn release(
    app: &AppHandle,
    caller: &Window,
    session: &DragSession,
) -> Result<bool, SerializableError> {
    let frame = match read_frame(app, Some(caller)) {
        Ok(frame) => frame,
        Err(error) => {
            emit_cancel(app, session, REASON_POINTER_UNAVAILABLE);
            return Err(error);
        }
    };
    match judge_release(frame.primary_down, frame.main_point) {
        ReleaseVerdict::Forged => {
            tracing::warn!(plugin_id = %session.plugin_id, "chip drag release while primary button is down");
            emit_cancel(app, session, REASON_FORGED_END);
            Err(errors::end_rejected())
        }
        ReleaseVerdict::Outside => {
            emit_cancel(app, session, REASON_RELEASED_OUTSIDE);
            Ok(false)
        }
        ReleaseVerdict::Drop(point) => {
            let params = with_host_point(drop_params(&session.drag_id), Some(point));
            let delivered = super::relay_hook::deliver_chip_drop(
                app,
                &session.caller_label,
                &session.instance_id,
                params,
            )
            .await;
            match delivered {
                Ok(outcome) => Ok(drop_inserted(&outcome)),
                Err(error) => {
                    // 主窗口没应答：不重试，让主窗口（若还在）撤掉会话。
                    emit_cancel(app, session, REASON_RELAY_UNAVAILABLE);
                    Err(error)
                }
            }
        }
    }
}
