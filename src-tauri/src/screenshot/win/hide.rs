//! 「截图时隐藏 StablEdge 窗口」：取帧前藏起本应用当前可见的窗口（主窗口、工作区窗口、插件窗口、
//! 岛形态等，不含框选窗口），会话结束按原列表恢复。
//!
//! 按 `windows()` 枚举而不是 `webview_windows()`：主窗口挂着浏览器标签子 WebView 时
//! 后者会漏掉它。最小化的窗口本来就不在画面里，不动它，免得恢复时被弹出来。

use tauri::{AppHandle, Manager};

use crate::ipc::constants::windows::is_screenshot_overlay_window;

/// 藏起可见窗口，返回藏了哪些（label）。
pub(crate) fn hide_app_windows(app: &AppHandle) -> Vec<String> {
    let mut hidden = Vec::new();
    for (label, window) in app.windows() {
        if is_screenshot_overlay_window(&label) {
            continue;
        }
        let visible = window.is_visible().unwrap_or(false);
        let minimized = window.is_minimized().unwrap_or(false);
        if !visible || minimized {
            continue;
        }
        match window.hide() {
            Ok(()) => hidden.push(label),
            Err(error) => tracing::debug!(%error, %label, "window not hidden for screenshot"),
        }
    }
    hidden
}

/// 恢复之前藏起的窗口（不抢焦点；目标窗口随后由调用方提到前面）。窗口已经关了就跳过。
pub(crate) fn restore_app_windows(app: &AppHandle, labels: &[String]) {
    for label in labels {
        let Some(window) = app.get_window(label) else {
            continue;
        };
        if let Err(error) = window.show() {
            tracing::debug!(%error, %label, "hidden window not restored after screenshot");
        }
    }
}
