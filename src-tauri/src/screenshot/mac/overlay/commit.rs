//! 交结果与取消（同 Windows 版 `commit.rs`）。
//!
//! 1. 主线程：把选区画成像素（几毫秒），状态机随即重画出「提交中」；
//! 2. 阻塞线程池：编 PNG、按宿主规则先校验一遍；会话还是这个会话才写剪贴板，再交宿主。
//!
//! 校验不过、编码期间按了 Esc（会话已结束），剪贴板都不动；宿主拒了就让覆盖层显示失败提示。

use super::{clipboard, export, ui};
use crate::screenshot::engine::geometry::Rect;
use crate::screenshot::mac::{flow, result};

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
    tauri::async_runtime::spawn_blocking(move || {
        let monitor = selection.monitor;
        let encoded = export::encode_png(&selection.image).and_then(|png| {
            // 和宿主 `commit_png` 同一套规则（只读文件头，很快）：不过的话剪贴板也别写。
            result::validate(&png, monitor.width, monitor.height)
                .map(|_| png)
                .map_err(|invalid| invalid.to_string())
        });
        drop(selection.image);
        let (app, session_id) = (selection.app, selection.session_id);
        // 编码期间会话已结束就不放了。
        if !flow::is_current(&session_id) {
            return;
        }
        let png = match encoded {
            Ok(png) => png,
            Err(reason) => {
                tracing::warn!(%reason, "screenshot result not encoded");
                super::reject_commit(&session_id);
                return;
            }
        };
        // 剪贴板写不进不拦提交：结果照样进输入框，只记一笔。
        if let Err(error) = clipboard::write_png(&png) {
            tracing::warn!(%error, "screenshot not copied to the clipboard");
        }
        if let Err(error) = flow::commit_png(&app, &session_id, screen, png) {
            tracing::warn!(code = %error.code, "screenshot result rejected by the host");
            super::reject_commit(&session_id);
        }
    });
}

/// 整次取消。经后台任务走宿主流程：主线程不同步调 Tauri。
pub(super) fn cancel() {
    let Some((app, session_id)) = ui::with_ui(|ui| (ui.app.clone(), ui.session_id.clone())) else {
        return;
    };
    crate::runtime::spawn_background(async move { flow::cancel_session(&app, &session_id) });
}
