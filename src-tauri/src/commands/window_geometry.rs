//! 窗口几何的 debug 级追踪（用户 11-05 反馈 F9 排查）。
//!
//! 退出登录 / 再登录会经过 `window_lock_size` / `window_unlock_size` 改窗口尺寸；把
//! inner/outer size、scale_factor 与主 webview bounds 落到同一条日志里，以后再出现
//! 「画面被切割」时能直接区分是 webview 尺寸失步，还是页面内部布局问题。

use crate::ipc::constants::windows;
use tauri::{Manager, Window};

/// 本模块日志的 tracing target，便于用 `RUST_LOG=stabledge::window_geometry=debug` 单独打开。
pub(crate) const TRACE_TARGET: &str = "stabledge::window_geometry";

/// 锁定登录尺寸前。
pub(crate) const PHASE_LOCK_BEFORE: &str = "lock.before";
/// 锁定登录尺寸后。
pub(crate) const PHASE_LOCK_AFTER: &str = "lock.after";
/// 解除登录尺寸锁后。
pub(crate) const PHASE_UNLOCK_AFTER: &str = "unlock.after";

/// 记录一次窗口几何快照；读取失败的字段记为 `None`，追踪本身绝不影响窗口命令。
pub(crate) fn trace_window_geometry(window: &Window, phase: &'static str) {
    if !tracing::enabled!(target: TRACE_TARGET, tracing::Level::DEBUG) {
        return;
    }
    let webview_bounds = window
        .app_handle()
        .get_webview(windows::MAIN)
        .and_then(|webview| webview.bounds().ok());
    tracing::debug!(
        target: TRACE_TARGET,
        phase,
        window = window.label(),
        inner_size = ?window.inner_size().ok(),
        outer_size = ?window.outer_size().ok(),
        scale_factor = ?window.scale_factor().ok(),
        maximized = ?window.is_maximized().ok(),
        main_webview_bounds = ?webview_bounds,
        "window geometry"
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phases_are_distinct_and_target_is_namespaced() {
        let phases = [PHASE_LOCK_BEFORE, PHASE_LOCK_AFTER, PHASE_UNLOCK_AFTER];
        for (i, a) in phases.iter().enumerate() {
            for b in &phases[i + 1..] {
                assert_ne!(a, b);
            }
        }
        assert!(TRACE_TARGET.starts_with("stabledge::"));
    }
}
