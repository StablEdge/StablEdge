//! 发 `screenshot_event`：`captured` 只发目标窗口（多窗口时别的窗口拿不到结果），
//! `ended` / `hotkey_state` 广播给所有应用窗口；`overlay_active` 不走事件，
//! 经框选窗口自己的通道发（见 [`super::overlay`]）。

use tauri::{AppHandle, Emitter, EventTarget};

use crate::ipc::constants::screenshot_events::SCREENSHOT_EVENT;
use crate::screenshot::types::{ScreenshotEndOutcome, ScreenshotEvent, ScreenshotHotkeyState};

fn broadcast(app: &AppHandle, event: ScreenshotEvent) {
    if let Err(error) = app.emit(SCREENSHOT_EVENT, event) {
        tracing::warn!(%error, "screenshot event not emitted");
    }
}

pub(crate) fn hotkey_state(app: &AppHandle, hotkey: &str, state: ScreenshotHotkeyState) {
    tracing::info!(hotkey, ?state, "screenshot hotkey state");
    broadcast(
        app,
        ScreenshotEvent::HotkeyState {
            hotkey: hotkey.to_owned(),
            state,
        },
    );
}

pub(crate) fn ended(
    app: &AppHandle,
    session_id: &str,
    outcome: ScreenshotEndOutcome,
    code: Option<&str>,
) {
    tracing::info!(session_id, ?outcome, code, "screenshot session ended");
    broadcast(
        app,
        ScreenshotEvent::Ended {
            session_id: session_id.to_owned(),
            outcome,
            code: code.map(str::to_owned),
        },
    );
}

/// 结果已暂存：只发给目标窗口。
pub(crate) fn captured(app: &AppHandle, target_label: &str, event: ScreenshotEvent) {
    let delivered = app.emit_to(
        EventTarget::webview_window(target_label),
        SCREENSHOT_EVENT,
        event,
    );
    if let Err(error) = delivered {
        tracing::warn!(%error, target_label, "screenshot result notice not delivered");
    }
}
