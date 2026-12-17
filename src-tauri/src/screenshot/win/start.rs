//! 开始一次截图：（按设置）藏窗 → 每块屏取一帧 → 起原生覆盖层 → 看门。
//! 之后的步骤（提交 / 取消）见 [`super::flow`]。

use std::time::Instant;

use tauri::{AppHandle, Manager};

use super::constants::{
    DEFAULT_WEBVIEW_OVERLAY, DISPLAY_POLL_INTERVAL, HIDE_SETTLE, OVERLAY_ENGINE_ENV,
    OVERLAY_ENGINE_NATIVE, OVERLAY_ENGINE_WEBVIEW, OVERLAY_READY_TIMEOUT,
};
use super::flow::{book, end, end_failed, is_current, session_gone};
use super::session::Screen;
use super::{hide, native, overlay, settings};
use crate::commands::error::CommandResult;
use crate::ipc::constants::windows::MAIN;
use crate::plugin::window::web::title_i18n;
use crate::screen_capture::{self, win32, Monitor};
use crate::screenshot::codes::{fail, retry, SCREENSHOT_CAPTURE_FAILED, SCREENSHOT_OVERLAY_FAILED};
use crate::screenshot::engine::i18n::resolve_locale;
use crate::screenshot::theme::noted_theme_dark;
use crate::screenshot::types::{ScreenshotEndOutcome, ScreenshotStartResult};
use crate::state::AppState;

/// 宿主 `AppState` 还没就绪（启动失败页、存储升级中）时的说明。
const STATE_NOT_READY: &str = "host state is not ready";

/// 开始截图。已有会话时把它提到前面并返回它的 id，不开新的。
pub(crate) async fn start(
    app: &AppHandle,
    target_label: &str,
) -> CommandResult<ScreenshotStartResult> {
    let started = Instant::now();
    // 热键回调也走这里：`AppState` 还没 manage 时回错，不 panic。
    let Some(state) = app.try_state::<AppState>() else {
        return Err(fail(SCREENSHOT_CAPTURE_FAILED, STATE_NOT_READY));
    };
    let stored = settings::load_or_default(&state.user_root());
    let id = uuid::Uuid::new_v4().simple().to_string();
    let begun = book().begin(&id, target_label, stored.auto_send);
    if let Err(existing) = begun {
        // 不管这次会话走的哪套覆盖层，两边都叫一声：没有对应窗口的那边什么都不做。
        native::raise(&existing);
        let labels = book()
            .current()
            .map(|session| session.labels())
            .unwrap_or_default();
        overlay::raise(app, labels.first());
        return Ok(ScreenshotStartResult {
            session_id: existing,
        });
    }
    if stored.hide_window {
        let hidden = hide::hide_app_windows(app);
        if !hidden.is_empty() {
            tokio::time::sleep(HIDE_SETTLE).await;
        }
        let kept = book().set_hidden(&id, hidden.clone());
        if !kept {
            hide::restore_app_windows(app, &hidden);
            return Err(session_gone());
        }
    }
    let screens = match grab_screens().await {
        Ok(screens) => screens,
        Err(reason) => {
            return Err(end_failed(
                app,
                &id,
                retry(SCREENSHOT_CAPTURE_FAILED, reason),
            ))
        }
    };
    let captured = Instant::now();
    let monitors: Vec<Monitor> = screens.iter().map(|screen| screen.monitor).collect();
    let attached = book().attach_screens(&id, screens);
    if !attached {
        return Err(session_gone());
    }
    let opened = if use_webview_overlay() {
        open_webview(app, &id, &monitors)
    } else {
        let Some(frames) = book().frames(&id) else {
            return Err(session_gone());
        };
        let user_root = state.user_root();
        native::open(native::Launch {
            app: app.clone(),
            session_id: id.clone(),
            screens: frames,
            dark: overlay_dark(app),
            locale: resolve_locale(&title_i18n::current_tag(Some(state.inner()))),
            brush: settings::load_brush(&user_root),
            user_root,
            started,
            captured,
        })
    };
    if let Err(reason) = opened {
        return Err(end_failed(
            app,
            &id,
            retry(SCREENSHOT_OVERLAY_FAILED, reason),
        ));
    }
    watch(app, &id, monitors);
    Ok(ScreenshotStartResult { session_id: id })
}

/// 这次走不走旧的 WebView 框选窗口（退路，见 [`DEFAULT_WEBVIEW_OVERLAY`]）。
fn use_webview_overlay() -> bool {
    match std::env::var(OVERLAY_ENGINE_ENV) {
        Ok(value) if value.eq_ignore_ascii_case(OVERLAY_ENGINE_WEBVIEW) => true,
        Ok(value) if value.eq_ignore_ascii_case(OVERLAY_ENGINE_NATIVE) => false,
        _ => DEFAULT_WEBVIEW_OVERLAY,
    }
}

/// 旧路径：每块屏建一个 WebView 框选窗口，前端画好首帧后经 `overlay_ready` 一起显示。
fn open_webview(app: &AppHandle, id: &str, monitors: &[Monitor]) -> Result<(), String> {
    tracing::info!(session_id = %id, "screenshot uses the webview overlay");
    for (index, monitor) in monitors.iter().enumerate() {
        overlay::open(app, id, index, *monitor)?;
    }
    Ok(())
}

/// 覆盖层用亮还是暗配色：跟应用主题；前端还没报过主题时跟系统主题
/// （和 `window_get_system_theme` 同一来源）。
fn overlay_dark(app: &AppHandle) -> bool {
    noted_theme_dark().unwrap_or_else(|| {
        app.get_window(MAIN).and_then(|window| window.theme().ok()) == Some(tauri::Theme::Dark)
    })
}

/// 每块屏取一帧（阻塞调用，放进阻塞线程池）。帧是不透明 BGRA，原生覆盖层直接上传，
/// 不再整帧换序。取帧期间显示器变了就算失败。
async fn grab_screens() -> Result<Vec<Screen>, String> {
    const BYTES_PER_PIXEL: usize = 4;
    let grabbed = tauri::async_runtime::spawn_blocking(|| {
        let monitors = screen_capture::monitors().map_err(|error| error.to_string())?;
        if monitors.is_empty() {
            return Err("no monitor to capture".to_owned());
        }
        let mut screens = Vec::with_capacity(monitors.len());
        for monitor in monitors {
            let frame = win32::capture_monitor_bgra(&monitor)?;
            let expected = monitor.width as usize * monitor.height as usize * BYTES_PER_PIXEL;
            if frame.len() != expected {
                return Err("display layout changed while capturing".to_owned());
            }
            screens.push(Screen::new(monitor, frame));
        }
        Ok(screens)
    })
    .await;
    grabbed.map_err(|error| error.to_string())?
}

/// 看门：覆盖层没按时画好首帧报失败；显示器布局变了（插拔、改分辨率）整体取消。
fn watch(app: &AppHandle, id: &str, monitors: Vec<Monitor>) {
    let app = app.clone();
    let id = id.to_owned();
    crate::runtime::spawn_background(async move {
        let deadline = tokio::time::Instant::now() + OVERLAY_READY_TIMEOUT;
        let mut ticker = tokio::time::interval(DISPLAY_POLL_INTERVAL);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticker.tick().await;
            if !is_current(&id) {
                return;
            }
            let shown = book().is_shown(&id);
            if !shown && tokio::time::Instant::now() >= deadline {
                tracing::warn!(session_id = %id, "screenshot overlays not ready in time");
                end(
                    &app,
                    &id,
                    ScreenshotEndOutcome::Failed,
                    Some(SCREENSHOT_OVERLAY_FAILED),
                );
                return;
            }
            let current = tauri::async_runtime::spawn_blocking(screen_capture::monitors).await;
            match current {
                Ok(Ok(current)) if current != monitors => {
                    tracing::info!(session_id = %id, "display layout changed; screenshot cancelled");
                    end(&app, &id, ScreenshotEndOutcome::Cancelled, None);
                    return;
                }
                Ok(Ok(_)) => {}
                Ok(Err(error)) => tracing::debug!(%error, "display layout not checked"),
                Err(error) => tracing::debug!(%error, "display layout check not run"),
            }
        }
    });
}
