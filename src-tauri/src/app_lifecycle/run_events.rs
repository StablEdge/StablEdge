//! 工作区窗口事件与应用运行期事件（`RunEvent::Resumed` / `RunEvent::Exit`）。

use crate::state::AppState;
use crate::{commands, ipc};
use tauri::{Emitter, Manager, RunEvent};

pub(crate) fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    // 所有窗口都要：任何承载 WebView2 的窗口移动后输入法候选框都依赖这次通知定位。
    super::webview_position::on_window_event(window, event);
    if ipc::constants::windows::is_plugin_window(window.label()) {
        crate::plugin::window::events::on_window_event(window, event);
        return;
    }
    if !ipc::constants::windows::is_workspace_window(window.label()) {
        return;
    }
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        // 系统发起的关闭（任务栏 / Alt+F4）不经前端；主窗口按「关闭行为」偏好处理。
        if commands::window_close_policy::is_main(window.label()) {
            api.prevent_close();
            commands::window_close_policy::on_main_close_requested(window);
        }
    }
    if let tauri::WindowEvent::Focused(true) = event {
        commands::window_workspace::on_window_focused(window.app_handle(), window.label());
        super::webview_focus::on_window_focused(window);
        // 回到前台：推送若已退出就自愈重建（节流 + 活着且绑定一致时不动）。
        crate::team_sync::on_window_focused(window.app_handle());
    }
    if let tauri::WindowEvent::Destroyed = event {
        commands::window_workspace::on_window_destroyed(window.app_handle(), window.label());
        crate::fs_watch::forget_window(window.label());
        if commands::window_close_policy::is_main(window.label()) {
            crate::plugin::window::topmost::reset(window.app_handle());
            crate::plugin::window::relay::on_main_destroyed();
        }
        super::webview_focus::forget_window(window.label());
        commands::desktop_notification_view::forget(window.label());
    }
    if let tauri::WindowEvent::ThemeChanged(theme) = event {
        // tao 刚按系统主题改写了窗口 DWM 暗色属性，先把 App 侧的明暗压回，
        // 再通知前端；见 `commands::window::reapply_window_backdrop`。直接传
        // `Window`：挂着浏览器标签时 `get_webview_window(MAIN)` 是 None，会静默跳过。
        commands::window::reapply_window_backdrop(window);
        let payload = commands::window::theme_wire_value(*theme);
        let _ = window.emit(ipc::constants::events::SYSTEM_THEME_CHANGED, payload);
    }
}

pub(crate) fn on_run_event(app_handle: &tauri::AppHandle, event: RunEvent) {
    // macOS Dock 图标被点（应用已在运行）：岛形态下弹出岛。工作区形态沿用系统默认行为。
    #[cfg(target_os = "macos")]
    if matches!(&event, RunEvent::Reopen { .. }) {
        commands::window_form::reveal_island(app_handle);
    }
    if matches!(&event, RunEvent::Resumed) {
        if let Some(state) = app_handle.try_state::<AppState>() {
            state.plugin_resume.on_runtime_resumed();
        }
    }
    // 全部窗口已销毁时不阻止退出：拦下来只会剩一个没有窗口可恢复的托盘进程。
    // 主窗口关闭已在 `CloseRequested` 拦截，正常路径不会走到这里，走到就记下来。
    if let RunEvent::ExitRequested { code: None, .. } = &event {
        tracing::warn!(
            windows = app_handle.windows().len(),
            "all windows destroyed; exiting without close-behavior interception"
        );
    }
    if let RunEvent::Exit = event {
        // 收尾顺序与纯终端宿主共用，见 `host::shutdown`。
        let state = app_handle.try_state::<AppState>();
        crate::host::shutdown::run_exit_cleanup(state.as_deref());
    }
}
