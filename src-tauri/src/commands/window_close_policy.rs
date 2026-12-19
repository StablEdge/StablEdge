//! 主窗口的系统级关闭请求（任务栏「关闭窗口」、Alt+F4、macOS 红色按钮）按「关闭行为」偏好处理。
//!
//! 为什么在宿主拦：标题栏 × 走前端 `handleCloseRequest`，会读偏好再决定收托盘 / 退出 / 询问；
//! 但系统发起的关闭直接走 `WM_CLOSE`，不经过前端，主窗口被销毁后进程随之退出，用户设的
//! 「最小化到托盘」形同虚设。这里在 `WindowEvent::CloseRequested` 上 `prevent_close`，
//! 按同一个偏好键分派，行为与标题栏 × 一致。
//!
//! 登录页 / 引导页的标题栏 × 走 `window_close`：主窗口上直接退出（见 [`close_window`]），
//! 不经过这里，不受偏好影响。

use tauri::{Emitter, Manager, Runtime, Window};

use crate::commands::window_form::{self, AppForm};
use crate::crash::ExitReason;
use crate::ipc::constants::{events, windows};
use crate::state::AppState;

/// UI 偏好键；与前端 `src/components/chrome/closeBehavior.ts::PREF_KEY_CLOSE_BEHAVIOR` 一致。
pub const PREF_KEY_CLOSE_BEHAVIOR: &str = "window.closeBehavior";
/// 偏好取值；与前端 `CloseBehavior` 联合类型一致。
const BEHAVIOR_ASK: &str = "ask";
const BEHAVIOR_TRAY: &str = "tray";
const BEHAVIOR_EXIT: &str = "exit";
const EXIT_CODE_OK: i32 = 0;
const LOG_TARGET: &str = "stabledge::window_close";

/// 主窗口关闭请求的处理方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
    /// 隐藏主窗口到托盘（与前端 `window_hide_to_tray` 一致）。
    Tray,
    /// 退出应用。
    Exit,
    /// 把主窗口拉到前台，交给前端弹确认框。
    Ask,
    /// 偏好是「退出」：交给前端，前端先检查未保存的修改再退出（没有工作区界面的页面
    /// 由 `mainCloseFallback` 走 `window_close` 直接退出）。
    ExitViaFrontend,
}

/// 按偏好原值决定关闭方式；缺省 / 非法值回退「最小化到托盘」（与前端默认一致）。
///
/// 岛形态下没有工作区界面可弹确认框，「询问」按托盘处理、「退出」直接退出。
pub fn decide_close_action(pref: Option<&str>, island: bool) -> CloseAction {
    match pref {
        Some(BEHAVIOR_EXIT) if !island => CloseAction::ExitViaFrontend,
        Some(BEHAVIOR_EXIT) => CloseAction::Exit,
        Some(BEHAVIOR_ASK) if !island => CloseAction::Ask,
        Some(BEHAVIOR_TRAY) => CloseAction::Tray,
        _ => CloseAction::Tray,
    }
}

/// 读取当前账号的关闭行为偏好；`AppState` 未就绪（启动失败 / 升级中）时为 `None`。
fn read_close_pref<R: Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    let state = app.try_state::<AppState>()?;
    crate::commands::ui_preferences::read_preference(&state.user_root(), PREF_KEY_CLOSE_BEHAVIOR)
}

/// `WindowEvent::CloseRequested`（仅主窗口，调用方已 `prevent_close`）：按偏好分派。
pub(crate) fn on_main_close_requested(window: &Window) {
    let app = window.app_handle();
    let island = window_form::current() == AppForm::Island;
    let action = decide_close_action(read_close_pref(app).as_deref(), island);
    tracing::info!(target: LOG_TARGET, ?action, "main window close requested by system");
    match action {
        // 不先退出岛形态：只是隐藏，前端仍渲染岛；从托盘恢复时 `reveal_island` 把岛弹回来。
        // 工作区几何只在真正退出前还原（`leave_island_before_exit`）。
        CloseAction::Tray => hide_to_tray(window),
        CloseAction::Exit => {
            window_form::leave_island_before_exit(app);
            exit_with(app, ExitReason::UserExit);
        }
        CloseAction::Ask | CloseAction::ExitViaFrontend => {
            if let Some(main) = app.get_window(windows::MAIN) {
                crate::commands::window_workspace::reveal(&main);
            }
            if let Err(error) = app.emit_to(windows::MAIN, events::MAIN_CLOSE_REQUESTED, ()) {
                tracing::warn!(target: LOG_TARGET, %error, "emit main close request failed");
            }
        }
    }
}

/// 只隐藏主窗口（其它工作区窗口不动），再刷新托盘菜单为「显示主窗口」。
/// 事件回调本就在主线程，直接刷新托盘即可。
fn hide_to_tray(window: &Window) {
    // macOS：全屏时红灯先退出全屏再隐藏，否则留下黑屏的全屏空间（保护清单 §67）。
    #[cfg(target_os = "macos")]
    let hidden = super::window_hide_macos::hide_window(window);
    #[cfg(not(target_os = "macos"))]
    let hidden = window.hide();
    if let Err(error) = hidden {
        tracing::warn!(target: LOG_TARGET, %error, "hide main window to tray failed");
    }
    // macOS 没有 `main-tray`（菜单栏托盘走 `window_macos_ensure_tray`，菜单不随显隐变化），
    // 隐藏即可。保护清单 §28。
    #[cfg(not(target_os = "macos"))]
    {
        let labels = super::window::snapshot_tray_labels();
        if let Err(error) =
            super::window::ensure_main_tray_on_main_thread(window.app_handle(), &labels)
        {
            tracing::error!(target: LOG_TARGET, %error, "refresh tray menu after close failed");
        }
    }
}

/// `window_close` 命令：主窗口（登录页 / 引导页的 ×）直接退出，其它窗口照常关闭。
///
/// 主窗口的 `close()` 会被上面的拦截按偏好收进托盘，所以这里不能走 `close()`。
pub(crate) fn close_window(window: &Window) -> tauri::Result<()> {
    if is_main(window.label()) {
        exit_with(window.app_handle(), ExitReason::UserExit);
        return Ok(());
    }
    window.close()
}

/// 退出应用的唯一入口：先登记退出原因（`RunEvent::Exit` 里落盘），再请求退出。
pub(crate) fn exit_with<R: Runtime>(app: &tauri::AppHandle<R>, reason: ExitReason) {
    crate::crash::set_exit_intent(reason);
    app.exit(EXIT_CODE_OK);
}

/// 只有主窗口需要拦截系统关闭；`workspace-*` 关掉就是关掉。
pub(crate) fn is_main(label: &str) -> bool {
    label == windows::MAIN
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_to_tray_when_missing_or_invalid() {
        assert_eq!(decide_close_action(None, false), CloseAction::Tray);
        assert_eq!(decide_close_action(Some(""), false), CloseAction::Tray);
        assert_eq!(decide_close_action(Some("bogus"), false), CloseAction::Tray);
        assert_eq!(decide_close_action(Some("tray"), false), CloseAction::Tray);
    }

    #[test]
    fn honors_exit_and_ask() {
        assert_eq!(
            decide_close_action(Some("exit"), false),
            CloseAction::ExitViaFrontend
        );
        assert_eq!(decide_close_action(Some("exit"), true), CloseAction::Exit);
        assert_eq!(decide_close_action(Some("ask"), false), CloseAction::Ask);
    }

    #[test]
    fn exit_outside_island_goes_through_frontend_unsaved_check() {
        assert_eq!(
            decide_close_action(Some("exit"), false),
            CloseAction::ExitViaFrontend
        );
    }

    #[test]
    fn exit_in_island_form_still_exits_directly() {
        assert_eq!(decide_close_action(Some("exit"), true), CloseAction::Exit);
    }

    #[test]
    fn ask_and_tray_unaffected_by_exit_handoff() {
        assert_eq!(decide_close_action(Some("ask"), false), CloseAction::Ask);
        assert_eq!(decide_close_action(Some("ask"), true), CloseAction::Tray);
        assert_eq!(decide_close_action(Some("tray"), false), CloseAction::Tray);
    }

    #[test]
    fn ask_in_island_form_falls_back_to_tray() {
        assert_eq!(decide_close_action(Some("ask"), true), CloseAction::Tray);
    }

    #[test]
    fn pref_key_matches_frontend() {
        assert_eq!(PREF_KEY_CLOSE_BEHAVIOR, "window.closeBehavior");
    }

    #[test]
    fn only_main_window_is_intercepted() {
        assert!(is_main("main"));
        assert!(!is_main("workspace-1-1"));
        assert!(!is_main("browser-tab-g1-a"));
    }
}
