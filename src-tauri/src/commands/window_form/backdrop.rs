//! 岛窗口的系统背板与圆角。

use super::{current, layout, AppForm, IslandLayout};
use tauri::Window;

/// 小球 / 提示条布局要的是一块全透明窗口，系统毛玻璃会在它们四周铺出磨砂矩形。
pub(crate) fn suppressed() -> bool {
    current() == AppForm::Island && layout() != IslandLayout::Capsule
}

#[cfg(target_os = "windows")]
pub(super) fn clear(window: &Window) {
    let _ = window_vibrancy::clear_acrylic(window);
    let _ = window_vibrancy::clear_mica(window);
}

#[cfg(target_os = "macos")]
pub(super) fn clear(window: &Window) {
    // 不直接调 `clear_vibrancy`：窗口上可能叠着多层背板，要全部藏起来；而且只显隐不摘除
    // （摘掉释放后 AppKit 仍引用旧视图会崩，保护清单 §37）。
    super::super::window_backdrop::clear_all(window);
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(super) fn clear(_window: &Window) {}

pub(super) fn restore(window: &Window) {
    // macOS 也走 reapply：它带着最近一次 App 明暗与「窗口背景」档位重套（M1/M2）。
    // 原先固定传 `dark=false`，现在 `apply` 会据此记明暗、设窗口外观，传死值会把深色
    // App 的窗口外观压回浅色。
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    super::super::window::reapply_window_backdrop(window);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = window;
}

/// Acrylic 是窗口级效果，CSS 圆角裁不到它；让 DWM 给窗口切圆角。
/// 岛窗口与不透明的无框插件窗口（`plugin::window::builder`）共用。
#[cfg(target_os = "windows")]
pub(crate) fn set_rounded_corners(window: &Window, rounded: bool) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DEFAULT, DWMWCP_ROUND,
        DWM_WINDOW_CORNER_PREFERENCE,
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let value: DWM_WINDOW_CORNER_PREFERENCE = if rounded {
        DWMWCP_ROUND
    } else {
        DWMWCP_DEFAULT
    };
    // SAFETY: hwnd 来自存活的 tauri 窗口；value 在调用期间有效且大小正确。
    unsafe {
        DwmSetWindowAttribute(
            hwnd.0 as windows_sys::Win32::Foundation::HWND,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            (&value as *const DWM_WINDOW_CORNER_PREFERENCE).cast(),
            std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
        );
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn set_rounded_corners(_window: &Window, _rounded: bool) {}
