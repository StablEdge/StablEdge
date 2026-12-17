//! 插件窗口的原生事件：焦点去抖、bounds 节流记忆、关闭与销毁清理、广播 `plugin_window_changed`。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter, Manager, Window, WindowEvent};

use super::bounds_store::{self, SavedBounds};
use super::types::{PluginWindowChangedPayload, PluginWindowCloseReason, PluginWindowState};
use super::WindowEntry;
use crate::ipc::constants::events::PLUGIN_WINDOW_CHANGED;
use crate::state::AppState;

/// `Focused(false)` 去抖：期间收到 `Focused(true)` 就丢弃（WebView 子窗口焦点抖动，§7.4）。
pub(crate) const FOCUS_DEBOUNCE: Duration = Duration::from_millis(150);
/// Moved / Resized 写 bounds 的节流间隔。
pub(crate) const BOUNDS_THROTTLE: Duration = Duration::from_millis(500);

#[derive(Default)]
struct EventState {
    /// 每个窗口的焦点变化代数：去抖期满时代数没变才发出失焦。
    focus_generation: HashMap<String, u64>,
    focused: HashMap<String, bool>,
    bounds_written_at: HashMap<String, Instant>,
}

static STATE: LazyLock<Mutex<EventState>> = LazyLock::new(Mutex::default);

fn state() -> MutexGuard<'static, EventState> {
    STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn emit_changed(
    app: &AppHandle,
    entry: &WindowEntry,
    state: PluginWindowState,
    reason: Option<PluginWindowCloseReason>,
) {
    let payload = PluginWindowChangedPayload {
        handle: entry.handle.clone(),
        plugin_id: entry.plugin_id.clone(),
        window_id: entry.window_id.clone(),
        state,
        reason,
    };
    if let Err(error) = app.emit(PLUGIN_WINDOW_CHANGED, payload) {
        tracing::warn!(%error, "emit plugin_window_changed failed");
    }
}

/// 节流判定（纯函数）：距上次写入不足间隔则跳过。
fn throttle_due(last: Option<Instant>, now: Instant) -> bool {
    last.is_none_or(|at| now.saturating_duration_since(at) >= BOUNDS_THROTTLE)
}

fn remember_bounds(window: &Window, entry: &WindowEntry) {
    if !entry.spec.remember_bounds {
        return;
    }
    let now = Instant::now();
    {
        let mut guard = state();
        if !throttle_due(guard.bounds_written_at.get(&entry.label).copied(), now) {
            return;
        }
        guard.bounds_written_at.insert(entry.label.clone(), now);
    }
    if window.is_minimized().unwrap_or(false) || window.is_maximized().unwrap_or(false) {
        return;
    }
    let (Ok(origin), Ok(size), Ok(scale)) = (
        window.outer_position(),
        window.inner_size(),
        window.scale_factor(),
    ) else {
        return;
    };
    let Some(app_state) = window.app_handle().try_state::<AppState>() else {
        return;
    };
    // 账号已切换：不往新账号写旧账号窗口的位置。
    if app_state.user_hash() != entry.scope_user_hash {
        return;
    }
    let logical = size.to_logical::<f64>(scale);
    let bounds = SavedBounds {
        x: origin.x,
        y: origin.y,
        width: logical.width.round() as u32,
        height: logical.height.round() as u32,
    };
    bounds_store::save(
        &app_state.user_root(),
        &entry.plugin_id,
        &entry.window_id,
        bounds,
    );
}

fn on_focus(app: &AppHandle, entry: &WindowEntry, focused: bool) {
    let generation = {
        let mut guard = state();
        let counter = guard
            .focus_generation
            .entry(entry.label.clone())
            .or_default();
        *counter += 1;
        *counter
    };
    if focused {
        publish_focus(app, entry, true);
        return;
    }
    let app = app.clone();
    let entry = entry.clone();
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(FOCUS_DEBOUNCE).await;
        let current = state().focus_generation.get(&entry.label).copied();
        if current == Some(generation) {
            publish_focus(&app, &entry, false);
        }
    });
}

/// 只在状态真的变化时广播（订阅初始态与变化分开发，§7.4）。
fn publish_focus(app: &AppHandle, entry: &WindowEntry, focused: bool) {
    let changed = state().focused.insert(entry.label.clone(), focused) != Some(focused);
    if changed {
        let value = if focused {
            PluginWindowState::Focused
        } else {
            PluginWindowState::Blurred
        };
        emit_changed(app, entry, value, None);
    }
}

fn on_destroyed(app: &AppHandle, label: &str) {
    {
        let mut guard = state();
        guard.focus_generation.remove(label);
        guard.focused.remove(label);
        guard.bounds_written_at.remove(label);
    }
    super::position::forget_window(label);
    super::reveal_gate::forget(label);
    super::listen_bridge::forget_window(app, label);
    let Some(entry) = super::remove(label) else {
        return;
    };
    if let (Some(app_state), Some(session)) = (app.try_state::<AppState>(), &entry.session) {
        app_state.plugin_workspace.close(&session.instance_id);
    }
    let reason = entry.closing.unwrap_or(PluginWindowCloseReason::User);
    if reason == PluginWindowCloseReason::User {
        super::autostart::note_user_closed(&entry.plugin_id, &entry.window_id);
    }
    tracing::info!(plugin_id = %entry.plugin_id, window_id = %entry.window_id, ?reason, "plugin window closed");
    emit_changed(app, &entry, PluginWindowState::Closed, Some(reason));
}

/// `app_lifecycle::run_events::on_window_event` 对插件窗口的分支。
///
/// 关闭不可拦截：没有 beforeclose，`CloseRequested` 直接放行。
pub(crate) fn on_window_event(window: &Window, event: &WindowEvent) {
    let label = window.label();
    let app = window.app_handle();
    match event {
        WindowEvent::CloseRequested { .. } => {
            super::update(label, |entry| {
                entry.closing.get_or_insert(PluginWindowCloseReason::User);
            });
        }
        WindowEvent::Destroyed => on_destroyed(app, label),
        WindowEvent::Focused(focused) => {
            if let Some(entry) = super::get(label) {
                on_focus(app, &entry, *focused);
            }
        }
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            if matches!(event, WindowEvent::Moved(_)) {
                super::position::on_moved(label);
            }
            if let Some(entry) = super::get(label) {
                remember_bounds(window, &entry);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_writes_are_throttled() {
        let now = Instant::now();
        assert!(throttle_due(None, now));
        assert!(!throttle_due(Some(now), now + BOUNDS_THROTTLE / 2));
        assert!(throttle_due(Some(now), now + BOUNDS_THROTTLE));
    }

    #[test]
    fn debounce_constants_match_the_plan() {
        assert_eq!(FOCUS_DEBOUNCE, Duration::from_millis(150));
        assert_eq!(BOUNDS_THROTTLE, Duration::from_millis(500));
    }
}
