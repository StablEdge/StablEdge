//! 开始一次截图：查屏幕录制授权 →（按设置）藏窗 → 每块屏冻结一帧 → 起原生覆盖层 → 看门。
//! 之后的步骤（提交 / 取消）见 [`super::flow`]。

use std::time::Instant;

use tauri::{AppHandle, Manager};

use super::capture::{self, Layout};
use super::constants::{DISPLAY_POLL_INTERVAL, HIDE_SETTLE, OVERLAY_READY_TIMEOUT};
use super::flow::{book, end, end_failed, is_current, session_gone};
use super::{hide, overlay, settings};
use crate::commands::error::CommandResult;
use crate::ipc::constants::windows::MAIN;
use crate::plugin::window::web::title_i18n;
use crate::screenshot::codes::{fail, retry, SCREENSHOT_CAPTURE_FAILED, SCREENSHOT_OVERLAY_FAILED};
use crate::screenshot::engine::i18n::resolve_locale;
use crate::screenshot::theme::noted_theme_dark;
use crate::screenshot::types::{ScreenshotEndOutcome, ScreenshotStartResult};
use crate::state::AppState;

/// 宿主 `AppState` 还没就绪（启动失败页、存储升级中）时的说明。
const STATE_NOT_READY: &str = "host state is not ready";
/// 屏幕录制没授权时的说明（只进日志 / 错误消息）。
const SCREEN_CAPTURE_NOT_GRANTED: &str = "screen recording permission not granted";

/// 开始截图。已有会话时把它提到前面并返回它的 id，不开新的。
pub(crate) async fn start(
    app: &AppHandle,
    target_label: &str,
) -> CommandResult<ScreenshotStartResult> {
    let started = Instant::now();
    let Some(state) = app.try_state::<AppState>() else {
        return Err(fail(SCREENSHOT_CAPTURE_FAILED, STATE_NOT_READY));
    };
    let stored = settings::load_or_default(&state.user_root());
    let id = uuid::Uuid::new_v4().simple().to_string();
    if let Err(existing) = book().begin(&id, target_label, stored.auto_send) {
        overlay::raise(app, &existing);
        return Ok(ScreenshotStartResult {
            session_id: existing,
        });
    }
    let granted = tauri::async_runtime::spawn_blocking(capture::screen_capture_granted)
        .await
        .unwrap_or(false);
    if !granted {
        capture::ask_for_screen_capture();
        return Err(end_failed(
            app,
            &id,
            fail(SCREENSHOT_CAPTURE_FAILED, SCREEN_CAPTURE_NOT_GRANTED),
        ));
    }
    if stored.hide_window {
        let hidden = hide::hide_app_windows(app);
        if !hidden.is_empty() {
            tokio::time::sleep(HIDE_SETTLE).await;
        }
        if !book().set_hidden(&id, hidden.clone()) {
            hide::restore_app_windows(app, &hidden);
            return Err(session_gone());
        }
    }
    let grabbed = tauri::async_runtime::spawn_blocking(capture::grab_all)
        .await
        .map_err(|error| error.to_string())
        .and_then(|grabbed| grabbed);
    let grabbed = match grabbed {
        Ok(grabbed) => grabbed,
        Err(reason) => {
            return Err(end_failed(
                app,
                &id,
                retry(SCREENSHOT_CAPTURE_FAILED, reason),
            ))
        }
    };
    let captured = Instant::now();
    let layouts: Vec<Layout> = grabbed.iter().map(|screen| screen.layout).collect();
    let monitors = grabbed.iter().map(|screen| screen.monitor).collect();
    if !book().attach_monitors(&id, monitors) {
        return Err(session_gone());
    }
    let user_root = state.user_root();
    let opened = overlay::open(overlay::Launch {
        app: app.clone(),
        session_id: id.clone(),
        screens: grabbed,
        dark: overlay_dark(app),
        locale: resolve_locale(&title_i18n::current_tag(Some(state.inner()))),
        brush: settings::load_brush(&user_root),
        user_root,
        started,
        captured,
    });
    if let Err(reason) = opened {
        return Err(end_failed(
            app,
            &id,
            retry(SCREENSHOT_OVERLAY_FAILED, reason),
        ));
    }
    watch(app, &id, layouts);
    Ok(ScreenshotStartResult { session_id: id })
}

/// 覆盖层用亮还是暗配色：跟应用主题；前端还没报过主题时跟主窗口（即系统）主题。
fn overlay_dark(app: &AppHandle) -> bool {
    noted_theme_dark().unwrap_or_else(|| {
        app.get_window(MAIN).and_then(|window| window.theme().ok()) == Some(tauri::Theme::Dark)
    })
}

/// 看门：覆盖层没按时显示报失败；显示器布局变了（插拔、改分辨率）整体取消。
fn watch(app: &AppHandle, id: &str, layouts: Vec<Layout>) {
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
            match tauri::async_runtime::spawn_blocking(capture::layout).await {
                Ok(Ok(current)) if current != layouts => {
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
