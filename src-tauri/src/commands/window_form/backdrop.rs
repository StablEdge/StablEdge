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
    let _ = window_vibrancy::clear_vibrancy(window);
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(super) fn clear(_window: &Window) {}

pub(super) fn restore(window: &Window) {
    #[cfg(target_os = "windows")]
    super::super::window::reapply_window_backdrop(window);
    #[cfg(target_os = "macos")]
    let _ = super::super::window::apply_window_backdrop(window, false);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = window;
}

/// Win10 工作区用直角。不透明的无框插件仍可请求圆角，透明插件不调用这里。
#[cfg(target_os = "windows")]
pub(crate) fn set_rounded_corners(window: &Window, rounded: bool) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DWMWCP_ROUND,
        DWM_WINDOW_CORNER_PREFERENCE,
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let value: DWM_WINDOW_CORNER_PREFERENCE =
        if rounded && !crate::ipc::constants::windows::is_workspace_window(window.label()) {
            DWMWCP_ROUND
        } else {
            DWMWCP_DONOTROUND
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
