//! 截图会话开始之后的步骤：框选窗口 bootstrap / 取帧 / ready / claim / commit / cancel，
//! 结束收尾与取结果。开始见 [`super::start`]。
//!
//! 账本 [`BOOK`] 的锁只包住账本读写，绝不在持锁时动窗口：窗口操作要排到主线程，
//! 而主线程上的窗口事件（用户关掉框选窗口）也要拿这把锁。

use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

use super::constants::RESULT_TTL;
use super::session::{overlay_label, parse_overlay_label, Book, ReadyOutcome, TakeError};
use super::{hide, native, notify, overlay, result};
use crate::commands::error::{CommandResult, SerializableError};
use crate::screenshot::codes::{
    fail, SCREENSHOT_RESULT_GONE, SCREENSHOT_RESULT_INVALID, SCREENSHOT_SESSION_NOT_FOUND,
};
use crate::screenshot::types::{ScreenshotEndOutcome, ScreenshotEvent, ScreenshotOverlayBootstrap};

/// 结果到期后再多等这么久才清理，免得和 [`RESULT_TTL`] 的边界判断撞在同一刻。
const EXPIRY_MARGIN: Duration = Duration::from_secs(1);

static BOOK: LazyLock<Mutex<Book>> = LazyLock::new(Mutex::default);

pub(super) fn book() -> MutexGuard<'static, Book> {
    BOOK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(super) fn is_current(id: &str) -> bool {
    book().current_id() == Some(id)
}

pub(super) fn session_gone() -> SerializableError {
    fail(
        SCREENSHOT_SESSION_NOT_FOUND,
        "screenshot session already ended",
    )
}

/// 迟到的调用（会话已结束、别的会话）：报会话不存在，并关掉这个多余的框选窗口。
fn late(app: &AppHandle, label: &str) -> SerializableError {
    if parse_overlay_label(label).is_some() {
        overlay::close(app, label);
    }
    session_gone()
}

/// 结束会话：关框选窗口、恢复隐藏的窗口、广播 `ended`。已经结束过返回 `false`。
pub(super) fn end(
    app: &AppHandle,
    id: &str,
    outcome: ScreenshotEndOutcome,
    code: Option<&str>,
) -> bool {
    let finished = book().finish(id);
    let Some(session) = finished else {
        return false;
    };
    native::close(id);
    overlay::close_all(app, &session.labels());
    hide::restore_app_windows(app, &session.hidden);
    notify::ended(app, id, outcome, code);
    true
}

/// 原生覆盖层全部显示了（看门的超时不再算它失败）。
pub(super) fn mark_shown(id: &str) -> bool {
    book().mark_shown(id)
}

/// 原生覆盖层里按了 Esc / 右键取消 / 关了窗口：整次按取消结束。
pub(super) fn cancel_session(app: &AppHandle, id: &str) {
    end(app, id, ScreenshotEndOutcome::Cancelled, None);
}

/// 以失败结束会话（广播带错误码的 `ended`），并把错误原样交回给调用方。
pub(super) fn end_failed(app: &AppHandle, id: &str, error: SerializableError) -> SerializableError {
    tracing::warn!(session_id = %id, code = %error.code, message = %error.message, "screenshot failed");
    end(
        app,
        id,
        ScreenshotEndOutcome::Failed,
        Some(error.code.as_str()),
    );
    error
}

/// 框选窗口挂载时取初始数据，并交来事件通道。
pub(crate) fn bootstrap(
    app: &AppHandle,
    label: &str,
    channel: Channel<ScreenshotEvent>,
) -> CommandResult<ScreenshotOverlayBootstrap> {
    let boot = book().bootstrap(label);
    let Some(boot) = boot else {
        return Err(late(app, label));
    };
    overlay::register_channel(label, channel);
    Ok(boot)
}

/// 本屏冻结帧（RGBA，物理像素）。账本的锁在取到共享帧后就放开，转格式不占锁。
pub(crate) fn frame(app: &AppHandle, label: &str) -> CommandResult<Vec<u8>> {
    let frame = book().frame(label);
    frame
        .map(|frame| overlay::bgra_to_rgba(&frame))
        .ok_or_else(|| late(app, label))
}

/// 某屏画好首帧；凑齐后一起显示，焦点给光标所在的屏。
pub(crate) fn ready(app: &AppHandle, label: &str) -> CommandResult<()> {
    let outcome = book().mark_ready(label);
    let Some(outcome) = outcome else {
        return Err(late(app, label));
    };
    if let ReadyOutcome::AllReady { monitors } = outcome {
        let Some((session_id, _)) = parse_overlay_label(label) else {
            return Err(late(app, label));
        };
        let labels: Vec<String> = (0..monitors.len())
            .map(|index| overlay_label(session_id, index))
            .collect();
        let cursor = app
            .cursor_position()
            .ok()
            .map(|position| (position.x, position.y));
        overlay::show_all(app, &labels, overlay::monitor_under(cursor, &monitors));
    }
    Ok(())
}

/// 某屏开始拉框：告诉本会话所有框选窗口，别的屏清掉自己的选区。
pub(crate) fn claim(app: &AppHandle, label: &str) -> CommandResult<()> {
    let located = book()
        .locate(label)
        .map(|(session, index)| (session.id.clone(), session.labels(), index));
    let Some((session_id, labels, index)) = located else {
        return Err(late(app, label));
    };
    let monitor_index = u32::try_from(index).map_err(|_| session_gone())?;
    overlay::send_to_overlays(
        &labels,
        &ScreenshotEvent::OverlayActive {
            session_id,
            monitor_index,
        },
    );
    Ok(())
}

/// 旧 WebView 框选窗口提交：按 label 定位到会话和屏号，再走 [`commit_png`]。
pub(crate) fn commit(app: &AppHandle, label: &str, png: Vec<u8>) -> CommandResult<()> {
    let located = book()
        .locate(label)
        .map(|(session, index)| (session.id.clone(), index));
    let Some((id, index)) = located else {
        return Err(late(app, label));
    };
    commit_png(app, &id, index, png)
}

/// 提交选区 PNG（按会话 id + 屏号定位）：校验 → 结束会话并暂存结果 → 收尾 → 只通知目标窗口。
/// 校验不过时会话不动，覆盖层可以重提或取消。
pub(super) fn commit_png(
    app: &AppHandle,
    id: &str,
    index: usize,
    png: Vec<u8>,
) -> CommandResult<()> {
    let monitor = book().monitor(id, index);
    let Some(monitor) = monitor else {
        return Err(session_gone());
    };
    let size = result::validate(&png, monitor.width, monitor.height).map_err(|invalid| {
        tracing::warn!(%invalid, "screenshot result rejected");
        fail(SCREENSHOT_RESULT_INVALID, invalid.to_string())
    })?;
    let byte_len = u32::try_from(png.len())
        .map_err(|_| fail(SCREENSHOT_RESULT_INVALID, "screenshot result too large"))?;
    let finished = {
        let mut book = book();
        let session = book.finish(id);
        if let Some(session) = &session {
            book.store_result(id, png, &session.target_label, Instant::now());
        }
        session
    };
    let Some(session) = finished else {
        return Err(session_gone());
    };
    sweep_later();
    native::close(id);
    overlay::close_all(app, &session.labels());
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
    Ok(())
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
        book().expire(Instant::now());
    });
}

/// 框选窗口点了取消 / 按了 Esc。
pub(crate) fn cancel(app: &AppHandle, label: &str) -> CommandResult<()> {
    let id = book().locate(label).map(|(session, _)| session.id.clone());
    let Some(id) = id else {
        return Err(late(app, label));
    };
    end(app, &id, ScreenshotEndOutcome::Cancelled, None);
    Ok(())
}

/// 用户自己关掉了某个框选窗口（Alt+F4）：整次会话按取消处理。
pub(crate) fn on_overlay_closed(app: &AppHandle, session_id: &str) {
    end(app, session_id, ScreenshotEndOutcome::Cancelled, None);
}

/// 目标窗口取结果：只给目标窗口、只给一次；调用方不对时不消费。
pub(crate) fn take_result(caller_label: &str, id: &str) -> CommandResult<Vec<u8>> {
    let taken = book().take_result(caller_label, id, Instant::now());
    taken.map_err(|error| match error {
        TakeError::Gone => fail(
            SCREENSHOT_RESULT_GONE,
            "screenshot result already taken or expired",
        ),
        TakeError::WrongWindow => fail(
            SCREENSHOT_SESSION_NOT_FOUND,
            "screenshot result belongs to another window",
        ),
    })
}
