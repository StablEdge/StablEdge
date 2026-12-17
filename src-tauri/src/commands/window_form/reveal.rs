//! 岛被系统入口再次唤起：任务栏固定图标 / 开始菜单（再启动一次 → 单实例回调）、
//! macOS Dock（`RunEvent::Reopen`）、托盘左键。
//!
//! 小球本来就置顶可见，只做 show + focus 用户看不出任何变化，所以还要通知前端展开胶囊。
//!
//! [`bring_main_to_front`]：插件窗口中继成功后把主窗口带到前台（岛形态下同样弹出岛）。

use super::{current, AppForm};
use crate::ipc::constants::{events, windows};
use tauri::{AppHandle, Emitter, Manager, Runtime};

const LOG_TARGET: &str = "window_form";

/// 处于岛形态时把小球拉到前台并请前端展开胶囊；返回是否已按岛处理。
///
/// 返回 `false` 时调用方照常走工作区窗口的恢复逻辑。
pub(crate) fn reveal_island<R: Runtime>(app: &AppHandle<R>) -> bool {
    if !should_reveal(current()) {
        return false;
    }
    // 按 `Window` 取：主窗口挂着浏览器标签时 `get_webview_window` 是 None。
    let Some(window) = app.get_window(windows::MAIN) else {
        return false;
    };
    if let Err(error) = window.show() {
        tracing::warn!(target: LOG_TARGET, %error, "reveal island: show failed");
    }
    if let Err(error) = window.set_focus() {
        tracing::warn!(target: LOG_TARGET, %error, "reveal island: set_focus failed");
    }
    if let Err(error) = app.emit_to(windows::MAIN, events::ISLAND_REVEAL_REQUESTED, ()) {
        tracing::warn!(target: LOG_TARGET, %error, "reveal island: emit failed");
    }
    true
}

/// 窗口中继的 `FOCUS_MAIN_ON_SUCCESS_METHODS`（reveal、insert_chip）与插件包裹 end 插入成功后
/// 把主窗口带到前台；岛形态下弹出岛。
pub(crate) fn bring_main_to_front<R: Runtime>(app: &AppHandle<R>) {
    if reveal_island(app) {
        return;
    }
    let Some(window) = app.get_window(windows::MAIN) else {
        return;
    };
    if matches!(window.is_minimized(), Ok(true)) {
        let _ = window.unminimize();
    }
    let _ = window.show();
    if let Err(error) = window.set_focus() {
        tracing::warn!(%error, "relay reveal: focus main window failed");
    }
}

fn should_reveal(form: AppForm) -> bool {
    form == AppForm::Island
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_island_form_is_revealed() {
        assert!(should_reveal(AppForm::Island));
        assert!(!should_reveal(AppForm::Workspace));
    }
}
