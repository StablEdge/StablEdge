//! 一次截图会话：（按设置）藏窗 → portal 交互截图 → 读出 PNG、校验 → 暂存、只通知目标窗口 → 收尾。
//! 事件与结果契约同 Windows（`docs/events.md` §2.72）：先 `captured` 只发目标窗口，再广播 `ended`。

use std::path::Path;
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use super::book::{Book, TakeError};
use super::constants::{HIDE_SETTLE, RESULT_MAX_BYTES, RESULT_TTL};
use super::portal::{self, Outcome};
use super::{hide, notify, result, settings};
use crate::commands::error::{CommandResult, SerializableError};
use crate::screenshot::codes::{
    fail, SCREENSHOT_CAPTURE_FAILED, SCREENSHOT_RESULT_GONE, SCREENSHOT_RESULT_INVALID,
    SCREENSHOT_SESSION_NOT_FOUND,
};
use crate::screenshot::types::{ScreenshotEndOutcome, ScreenshotEvent, ScreenshotStartResult};
use crate::state::AppState;

/// 宿主 `AppState` 还没就绪（启动失败页、存储升级中）时的说明。
const STATE_NOT_READY: &str = "host state is not ready";
/// 结果到期后再多等这么久才清理，免得和 [`RESULT_TTL`] 的边界判断撞在同一刻。
const EXPIRY_MARGIN: Duration = Duration::from_secs(1);

static BOOK: LazyLock<Mutex<Book>> = LazyLock::new(Mutex::default);

fn book() -> MutexGuard<'static, Book> {
    BOOK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 开始截图。已有会话时返回它的 id，不开新的（系统截图界面已经在前面）。
pub(super) fn start(app: &AppHandle, target_label: &str) -> CommandResult<ScreenshotStartResult> {
    let Some(state) = app.try_state::<AppState>() else {
        return Err(fail(SCREENSHOT_CAPTURE_FAILED, STATE_NOT_READY));
    };
    let stored = settings::load_or_default(&state.user_root());
    let id = uuid::Uuid::new_v4().simple().to_string();
    if let Err(existing) = book().begin(&id, target_label, stored.auto_send) {
        return Ok(ScreenshotStartResult {
            session_id: existing,
        });
    }
    let session_app = app.clone();
    let session_id = id.clone();
    crate::runtime::spawn_background(async move {
        run(&session_app, &session_id, stored.hide_window).await;
    });
    Ok(ScreenshotStartResult { session_id: id })
}

async fn run(app: &AppHandle, id: &str, hide_window: bool) {
    if hide_window {
        let hidden = hide::hide_app_windows(app);
        if !hidden.is_empty() {
            tokio::time::sleep(HIDE_SETTLE).await;
        }
        if !book().set_hidden(id, hidden.clone()) {
            hide::restore_app_windows(app, &hidden);
            return;
        }
    }
    match portal::screenshot().await {
        Ok(Outcome::Saved(path)) => match read_png(&path).await {
            Ok(png) => commit(app, id, png),
            Err(reason) => end_failed(app, id, SCREENSHOT_RESULT_INVALID, &reason),
        },
        Ok(Outcome::Cancelled) => end(app, id, ScreenshotEndOutcome::Cancelled, None),
        Err(reason) => end_failed(app, id, SCREENSHOT_CAPTURE_FAILED, &reason),
    }
}

/// 读系统存下的图片。系统存在用户自己的目录里（GNOME 是「图片」下），不删它。
async fn read_png(path: &Path) -> Result<Vec<u8>, String> {
    let meta = tokio::fs::metadata(path)
        .await
        .map_err(|e| format!("screenshot file unreadable: {e}"))?;
    let limit = u64::try_from(RESULT_MAX_BYTES).unwrap_or(u64::MAX);
    if meta.len() > limit {
        return Err(format!(
            "screenshot file is {} bytes, over the {RESULT_MAX_BYTES} byte limit",
            meta.len()
        ));
    }
    tokio::fs::read(path)
        .await
        .map_err(|e| format!("screenshot file unreadable: {e}"))
}

/// 校验 → 结束会话并暂存结果 → 恢复窗口 → 只通知目标窗口 → 广播 `ended`。
fn commit(app: &AppHandle, id: &str, png: Vec<u8>) {
    // 选区由系统界面在屏幕范围内框出，这里只校验 PNG 头与字节上限，不另比显示器尺寸。
    let size = match result::validate(&png, u32::MAX, u32::MAX) {
        Ok(size) => size,
        Err(invalid) => {
            end_failed(app, id, SCREENSHOT_RESULT_INVALID, &invalid.to_string());
            return;
        }
    };
    let Ok(byte_len) = u32::try_from(png.len()) else {
        end_failed(
            app,
            id,
            SCREENSHOT_RESULT_INVALID,
            "screenshot result too large",
        );
        return;
    };
    let finished = {
        let mut book = book();
        let session = book.finish(id);
        if let Some(session) = &session {
            book.store(id, &session.target_label, png, Instant::now());
        }
        session
    };
    let Some(session) = finished else {
        return;
    };
    sweep_later();
    hide::restore_app_windows(app, &session.hidden);
    bring_forward(app, &session.target_label);
    notify::captured(
        app,
        &session.target_label,
        ScreenshotEvent::Captured {
            session_id: id.to_owned(),
            target_label: session.target_label.clone(),
            width: size.width,
            height: size.height,
            byte_len,
            auto_send: session.auto_send,
        },
    );
    notify::ended(app, id, ScreenshotEndOutcome::Committed, None);
}

/// 结束会话：恢复藏起的窗口、广播 `ended`。已经结束过就什么都不做。
fn end(app: &AppHandle, id: &str, outcome: ScreenshotEndOutcome, code: Option<&str>) {
    let finished = book().finish(id);
    let Some(session) = finished else {
        return;
    };
    hide::restore_app_windows(app, &session.hidden);
    notify::ended(app, id, outcome, code);
}

fn end_failed(app: &AppHandle, id: &str, code: &str, reason: &str) {
    tracing::warn!(session_id = %id, code, reason, "screenshot failed");
    end(app, id, ScreenshotEndOutcome::Failed, Some(code));
}

/// 结果送到后把目标窗口提到前面，用户能马上看到输入框里的截图。
fn bring_forward(app: &AppHandle, label: &str) {
    let Some(window) = app.get_window(label) else {
        return;
    };
    if window.is_minimized().unwrap_or(false) {
        if let Err(error) = window.unminimize() {
            tracing::debug!(%error, label, "screenshot target not unminimized");
        }
    }
    let shown = window.show().and_then(|()| window.set_focus());
    if let Err(error) = shown {
        tracing::debug!(%error, label, "screenshot target not focused");
    }
}

/// 没人取的结果到期后清掉。
fn sweep_later() {
    crate::runtime::spawn_background(async {
        tokio::time::sleep(RESULT_TTL + EXPIRY_MARGIN).await;
        book().expire(Instant::now(), RESULT_TTL);
    });
}

/// 目标窗口取结果：只给目标窗口、只给一次；调用方不对时不消费。
pub(super) fn take_result(caller_label: &str, id: &str) -> CommandResult<Vec<u8>> {
    let taken = book().take(caller_label, id, Instant::now(), RESULT_TTL);
    taken.map_err(|error| -> SerializableError {
        match error {
            TakeError::Gone => fail(
                SCREENSHOT_RESULT_GONE,
                "screenshot result already taken or expired",
            ),
            TakeError::WrongWindow => fail(
                SCREENSHOT_SESSION_NOT_FOUND,
                "screenshot result belongs to another window",
            ),
        }
    })
}
