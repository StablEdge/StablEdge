//! 交结果与取消。
//!
//! 提交分三步，UI 线程只做不得不在它上面做的：
//! 1. UI 线程：Direct2D 把选区画成像素（几毫秒），随即重画出「提交中」；
//! 2. 阻塞线程池：编 PNG（4K 整屏要上百毫秒）、按宿主规则先校验一遍、打包剪贴板 DIB，
//!    放进 [`ENCODED`] 再投线程消息叫醒 UI 线程；
//! 3. UI 线程：会话还是这个会话才写剪贴板（剪贴板要求主窗口在本线程），再交宿主。
//!
//! 校验不过、编码期间按了 Esc（会话已关，消息循环已退），剪贴板都不动。

use std::sync::{Mutex, MutexGuard};

use windows::Win32::System::Threading::GetCurrentThreadId;

use super::constants::WM_EXPORT_READY;
use super::export::{self, Exported};
use super::{clipboard, ui};
use crate::screen_capture::Monitor;
use crate::screenshot::engine::geometry::Rect;
use crate::screenshot::win::{flow, result};

/// 编好的结果：PNG 交宿主，DIB 写剪贴板。
struct Encoded {
    session_id: String,
    screen: usize,
    result: Result<(Vec<u8>, Vec<u8>), String>,
}

/// 阻塞线程编好、等 UI 线程来取的结果。一次会话同时只有一个提交（提交中不接新的提交），
/// 但编码中途取消、紧接着开新会话再提交时，旧会话的结果可能晚到，所以按会话 id 取，不用单槽。
static ENCODED: Mutex<Vec<Encoded>> = Mutex::new(Vec::new());

fn encoded() -> MutexGuard<'static, Vec<Encoded>> {
    ENCODED
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 状态机要求提交第 `screen` 块屏上的 `rect`。
pub(super) fn start(screen: usize, rect: Rect) {
    let Some(exported) = ui::export_selection(screen, rect) else {
        return;
    };
    let selection = match exported {
        Ok(selection) => selection,
        Err(reason) => {
            tracing::warn!(%reason, "screenshot selection not exported");
            ui::commit_rejected();
            return;
        }
    };
    // SAFETY: 只读当前线程（UI 线程）的 id，编好后把消息投回这里。
    let thread_id = unsafe { GetCurrentThreadId() };
    tauri::async_runtime::spawn_blocking(move || {
        let result = encode(&selection.image, selection.monitor);
        let session_id = selection.session_id;
        // 编码期间会话已结束就不放了（结果很大，没人取就一直占着内存）。
        if !flow::is_current(&session_id) {
            return;
        }
        encoded().push(Encoded {
            session_id: session_id.clone(),
            screen,
            result,
        });
        // 放进去之后 UI 线程才退出的情形：投不进去就自己清；投进去但没来得及取的，由线程收尾时清。
        if !super::post(thread_id, WM_EXPORT_READY) {
            discard(&session_id);
        }
    });
}

fn encode(image: &Exported, monitor: Monitor) -> Result<(Vec<u8>, Vec<u8>), String> {
    let png = export::encode_png(image)?;
    // 和宿主 `commit_png` 同一套规则（只读文件头，很快）：不过的话剪贴板也别写。
    result::validate(&png, monitor.width, monitor.height).map_err(|invalid| invalid.to_string())?;
    let dib = clipboard::pack_dib(image.width, image.height, &image.bgra)
        .ok_or("clipboard image not packed")?;
    Ok((png, dib))
}

/// UI 线程收到 [`WM_EXPORT_READY`]：写剪贴板，交宿主。
pub(super) fn on_encoded() {
    let Some((app, session_id)) = ui::session() else {
        return;
    };
    // 取出本会话的；别的会话留下的都是已结束会话的晚到结果，顺手丢掉。
    let done = {
        let mut pending = encoded();
        let mine = pending
            .iter()
            .position(|encoded| encoded.session_id == session_id)
            .map(|at| pending.swap_remove(at));
        pending.clear();
        mine
    };
    let Some(done) = done else {
        return;
    };
    let (png, dib) = match done.result {
        Ok(encoded) => encoded,
        Err(reason) => {
            tracing::warn!(%reason, "screenshot result not encoded");
            ui::commit_rejected();
            return;
        }
    };
    match ui::window_of(done.screen) {
        Some(owner) => {
            // 剪贴板写不进（别的程序正占着）不拦提交：结果照样进输入框，只记一笔。
            if let Err(error) = clipboard::write(owner, &dib, &png) {
                tracing::warn!(%error, "screenshot not copied to the clipboard");
            }
        }
        None => tracing::warn!("screenshot clipboard owner window gone"),
    }
    drop(dib);
    let screen = done.screen;
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = flow::commit_png(&app, &session_id, screen, png) {
            tracing::warn!(code = %error.code, "screenshot result rejected by the host");
            // 会话已经被取消时这里找不到 UI 线程，静默。
            super::reject_commit(&session_id);
        }
    });
}

/// 丢掉某个会话留下、没人取的结果。
pub(super) fn discard(session_id: &str) {
    encoded().retain(|encoded| encoded.session_id != session_id);
}

/// 整次取消。经后台任务走宿主流程：UI 线程不同步调 Tauri。
pub(super) fn cancel() {
    let Some((app, session_id)) = ui::session() else {
        return;
    };
    crate::runtime::spawn_background(async move { flow::cancel_session(&app, &session_id) });
}
