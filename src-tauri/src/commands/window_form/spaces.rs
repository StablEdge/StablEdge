//! macOS：让岛出现在其它应用的全屏 Space 里。
//!
//! 普通前台应用的窗口进不了别的应用的全屏 Space，置顶也没用。要同时满足三条：
//! 窗口 `CanJoinAllSpaces`（每个 Space 都有它）、`FullScreenAuxiliary`（允许叠在全屏
//! 窗口上）、进程是 UIElement（不占 Dock）。Electron `visibleOnFullScreen` 是同一做法。
//! 隐藏 Dock 图标正好与 Windows 上岛不进任务栏一致；出岛时三条全部还原。
//! 其它平台为 no-op。

use tauri::Window;

#[cfg(target_os = "macos")]
mod imp {
    use objc2::{msg_send, runtime::AnyObject};
    use tauri::{Manager, Window};

    /// `NSWindowCollectionBehaviorMoveToActiveSpace`：与 `CanJoinAllSpaces` 互斥，必须清掉。
    const MOVE_TO_ACTIVE_SPACE: usize = 1 << 1;
    /// `NSWindowCollectionBehaviorFullScreenAuxiliary`。
    const FULL_SCREEN_AUXILIARY: usize = 1 << 8;
    const LOG_TARGET: &str = "window_form";

    fn next_behavior(current: usize, enabled: bool) -> usize {
        if enabled {
            (current | FULL_SCREEN_AUXILIARY) & !MOVE_TO_ACTIVE_SPACE
        } else {
            current & !FULL_SCREEN_AUXILIARY
        }
    }

    /// AppKit 只能在主线程改窗口属性；同步命令通常已在主线程，但退出路径不保证。
    fn set_full_screen_auxiliary(window: &Window, enabled: bool) {
        let target = window.clone();
        let result = window.run_on_main_thread(move || {
            let Ok(ptr) = target.ns_window() else {
                return;
            };
            if ptr.is_null() {
                return;
            }
            // SAFETY: ptr 是存活 tauri 窗口的 NSWindow，在主线程上访问；
            // collectionBehavior 是 NSUInteger。
            unsafe {
                let ns_window: &AnyObject = &*ptr.cast::<AnyObject>();
                let current: usize = msg_send![ns_window, collectionBehavior];
                let next = next_behavior(current, enabled);
                let _: () = msg_send![ns_window, setCollectionBehavior: next];
            }
        });
        if let Err(error) = result {
            tracing::warn!(target: LOG_TARGET, %error, "set full screen auxiliary failed");
        }
    }

    pub(super) fn enter(window: &Window) {
        if let Err(error) = window.set_visible_on_all_workspaces(true) {
            tracing::warn!(target: LOG_TARGET, %error, "join all spaces failed");
        }
        set_full_screen_auxiliary(window, true);
        if let Err(error) = window.app_handle().set_dock_visibility(false) {
            tracing::warn!(target: LOG_TARGET, %error, "hide dock icon failed");
        }
    }

    pub(super) fn leave(window: &Window) {
        if let Err(error) = window.app_handle().set_dock_visibility(true) {
            tracing::warn!(target: LOG_TARGET, %error, "show dock icon failed");
        }
        set_full_screen_auxiliary(window, false);
        if let Err(error) = window.set_visible_on_all_workspaces(false) {
            tracing::warn!(target: LOG_TARGET, %error, "leave all spaces failed");
        }
        // 进程从 UIElement 转回前台应用后不会自动激活，工作区窗口会落在别的应用后面。
        let _ = window.set_focus();
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn behavior_round_trips() {
            let original = MOVE_TO_ACTIVE_SPACE | 1;
            let entered = next_behavior(original, true);
            assert_eq!(entered & FULL_SCREEN_AUXILIARY, FULL_SCREEN_AUXILIARY);
            assert_eq!(entered & MOVE_TO_ACTIVE_SPACE, 0);
            assert_eq!(next_behavior(entered, false) & FULL_SCREEN_AUXILIARY, 0);
        }
    }
}

/// 进岛：加入所有 Space（含全屏 Space）并隐藏 Dock 图标。
pub(super) fn enter(window: &Window) {
    #[cfg(target_os = "macos")]
    imp::enter(window);
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// 出岛：撤销 [`enter`] 的全部改动。
pub(super) fn leave(window: &Window) {
    #[cfg(target_os = "macos")]
    imp::leave(window);
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}
