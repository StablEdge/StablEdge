//! 运行时流程的中继打戳（start / end），以及和壳页流程（[`super::shell`]：轮询与信号）共用的
//! 会话槽、帧读取与向主窗口投信号。
//! 判定规则在 [`super`]、[`super::session`]、[`super::geometry`]，这里只串起来并投递事件。

use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Instant;

use serde_json::Value;
#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter, Manager, Window};

use super::geometry::{classify, viewport_point, PointerTarget};
use super::session::{DragSession, SessionFault, SessionKey, SessionSlot};
use super::types::{
    PluginChipDragPoint, PluginChipDragWindowSignalKind, PluginChipDragWindowSignalPayload,
};
use super::{
    drag_id, errors, phase, pointer, with_host_point, CHAT_CHIP_DRAG_METHOD,
    CHIP_DRAG_MAX_DURATION, CHIP_DRAG_WATCHDOG_SLACK, PHASE_START, REASON_FORGED_END,
    REASON_POINTER_UNAVAILABLE, REASON_SUPERSEDED, REASON_TIMEOUT,
};
use crate::commands::error::SerializableError;
use crate::ipc::constants::plugin_window_events::PLUGIN_CHIP_DRAG_WINDOW_SIGNAL;
use crate::ipc::constants::windows::MAIN;

static SLOT: LazyLock<Mutex<SessionSlot>> = LazyLock::new(Mutex::default);

pub(super) fn slot() -> MutexGuard<'static, SessionSlot> {
    SLOT.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 一帧读数：光标下是谁，以及在主窗口 / 本窗口里的视口坐标。
pub(super) struct Frame {
    pub(super) primary_down: bool,
    pub(super) escape_down: bool,
    pub(super) main_point: Option<PluginChipDragPoint>,
    pub(super) self_point: Option<PluginChipDragPoint>,
}

pub(super) fn read_frame(
    app: &AppHandle,
    caller: Option<&Window>,
) -> Result<Frame, SerializableError> {
    let snapshot = pointer::read()?;
    let main = app.get_window(MAIN);
    let main_root = main.as_ref().map_or(0, pointer::root_of);
    let caller_root = caller.map_or(0, pointer::root_of);
    let target = classify(snapshot.top_root, main_root, caller_root);
    let point_in = |window: Option<&Window>| {
        window
            .and_then(pointer::client_area)
            .and_then(|area| viewport_point(snapshot.cursor, area))
    };
    Ok(Frame {
        primary_down: snapshot.primary_down,
        escape_down: snapshot.escape_down,
        main_point: (target == PointerTarget::Main)
            .then(|| point_in(main.as_ref()))
            .flatten(),
        self_point: (target == PointerTarget::SelfWindow)
            .then(|| point_in(caller))
            .flatten(),
    })
}

pub(super) fn emit_signal(
    app: &AppHandle,
    session: &DragSession,
    kind: PluginChipDragWindowSignalKind,
    point: Option<PluginChipDragPoint>,
    reason: Option<&str>,
) {
    let payload = PluginChipDragWindowSignalPayload {
        kind,
        drag_id: session.drag_id.clone(),
        instance_id: session.instance_id.clone(),
        plugin_id: session.plugin_id.clone(),
        point,
        reason: reason.map(str::to_string),
    };
    if let Err(error) = app.emit_to(MAIN, PLUGIN_CHIP_DRAG_WINDOW_SIGNAL, &payload) {
        tracing::warn!(%error, "emit plugin_chip_drag_window_signal failed");
    }
}

pub(super) fn emit_cancel(app: &AppHandle, session: &DragSession, reason: &str) {
    emit_signal(
        app,
        session,
        PluginChipDragWindowSignalKind::Cancel,
        None,
        Some(reason),
    );
}

/// 会话核对失败 → 错误；过期的会话顺带通知主窗口取消。
pub(super) fn fault_error(app: &AppHandle, fault: SessionFault) -> SerializableError {
    match fault {
        SessionFault::Missing => errors::session_expired(),
        SessionFault::Mismatch => errors::session_mismatch("caller or drag_id"),
        SessionFault::Expired(session) => {
            emit_cancel(app, &session, REASON_TIMEOUT);
            errors::session_expired()
        }
    }
}

fn spawn_watchdog(app: &AppHandle, drag_id: String) {
    let app = app.clone();
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(CHIP_DRAG_MAX_DURATION + CHIP_DRAG_WATCHDOG_SLACK).await;
        let expired = slot().expire_if(&drag_id, Instant::now(), CHIP_DRAG_MAX_DURATION);
        if let Some(session) = expired {
            emit_cancel(&app, &session, REASON_TIMEOUT);
        }
    });
}

/// 中继打戳：`chat.chip_drag` 以外的方法原样返回。身份参数全部来自宿主登记表（`relay::caller_of`）。
pub(crate) fn stamp_relay(
    app: &AppHandle,
    caller_label: &str,
    instance_id: &str,
    plugin_id: &str,
    method: &str,
    params: Value,
) -> Result<Value, SerializableError> {
    if method != CHAT_CHIP_DRAG_METHOD {
        return Ok(params);
    }
    let drag_id = drag_id(&params)?;
    let caller = app.get_window(caller_label);
    if phase(&params) == Some(PHASE_START) {
        let frame = read_frame(app, caller.as_ref())?;
        let session = DragSession::new(
            caller_label,
            instance_id,
            plugin_id,
            &drag_id,
            Instant::now(),
        );
        if let Some(replaced) = slot().begin(session) {
            emit_cancel(app, &replaced, REASON_SUPERSEDED);
        }
        spawn_watchdog(app, drag_id);
        return Ok(with_host_point(params, frame.main_point));
    }
    let key = SessionKey {
        caller_label,
        instance_id,
        drag_id: &drag_id,
    };
    let finished = slot().finish(key, Instant::now(), CHIP_DRAG_MAX_DURATION);
    let session = finished.map_err(|fault| fault_error(app, fault))?;
    let frame = match read_frame(app, caller.as_ref()) {
        Ok(frame) => frame,
        Err(error) => {
            emit_cancel(app, &session, REASON_POINTER_UNAVAILABLE);
            return Err(error);
        }
    };
    if frame.primary_down {
        // 系统主键仍按着却收到了结束：不是真松手，按插件伪造的结束处理。
        tracing::warn!(plugin_id = %session.plugin_id, "chip drag end while primary button is down");
        emit_cancel(app, &session, REASON_FORGED_END);
        return Err(errors::end_rejected());
    }
    Ok(with_host_point(params, frame.main_point))
}
