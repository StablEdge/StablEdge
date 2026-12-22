//! 宿主改插件窗口的位置 / 大小（布局切换、`set_position`）。
//!
//! 位置和大小一起变时必须**一次**改完：以前先 `set_size` 再 `set_position`，中间那一帧窗口
//! 左上角不动、往右下长，锚在右下角的内容（桌宠贴视口右下）先跳过去再跳回来，右键弹菜单、
//! 收起时就闪一下。Windows 上对 hwnd 调一次 `SetWindowPos`，不改层级、不抢焦点。
//! macOS 上对 NSWindow 调一次 `setFrame:display:`（`native_move_macos.rs`，§94）。
//! 其他平台没有这条通路，保留两步写法。只改位置时一直是一次调用。

#[cfg(feature = "gui")]
use tauri::{PhysicalPosition, Position, Window};

use super::codes;
use super::geometry::{Point, Size as PxSize};
use super::position;
use crate::commands::error::SerializableError;

/// 这次要发几次原生调用。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum MovePlan {
    /// 只改位置：一次 `set_position`。
    PositionOnly,
    /// 位置和大小一起改：Windows 上一次 `SetWindowPos`。
    PositionAndSize,
}

pub(super) fn move_plan(size: Option<PxSize>) -> MovePlan {
    match size {
        Some(_) => MovePlan::PositionAndSize,
        None => MovePlan::PositionOnly,
    }
}

pub(super) fn move_window(
    window: &Window,
    origin: Point,
    size: Option<PxSize>,
) -> Result<(), SerializableError> {
    position::note_host_move(window.label());
    match (move_plan(size), size) {
        (MovePlan::PositionAndSize, Some(size)) => set_bounds(window, origin, size),
        _ => set_position(window, origin),
    }
}

fn set_position(window: &Window, origin: Point) -> Result<(), SerializableError> {
    window
        .set_position(Position::Physical(PhysicalPosition::new(
            origin.x, origin.y,
        )))
        .map_err(|error| codes::open_failed("set_position", error))
}

/// `SetWindowPos` 的标志：同时改位置和大小（不带 NOMOVE / NOSIZE），不动 Z 序，不激活窗口。
#[cfg(target_os = "windows")]
fn set_bounds_flags() -> windows_sys::Win32::UI::WindowsAndMessaging::SET_WINDOW_POS_FLAGS {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SWP_NOACTIVATE, SWP_NOZORDER};
    SWP_NOZORDER | SWP_NOACTIVATE
}

#[cfg(target_os = "windows")]
fn set_bounds(window: &Window, origin: Point, size: PxSize) -> Result<(), SerializableError> {
    use windows_sys::Win32::UI::WindowsAndMessaging::SetWindowPos;
    let hwnd = window
        .hwnd()
        .map_err(|error| codes::open_failed("hwnd", error))?;
    let width = i32::try_from(size.width).unwrap_or(i32::MAX);
    let height = i32::try_from(size.height).unwrap_or(i32::MAX);
    // SAFETY: hwnd 来自存活的 tauri 窗口；hWndInsertAfter 为空且带 SWP_NOZORDER，不改层级。
    let ok = unsafe {
        SetWindowPos(
            hwnd.0 as windows_sys::Win32::Foundation::HWND,
            std::ptr::null_mut(),
            origin.x,
            origin.y,
            width,
            height,
            set_bounds_flags(),
        )
    };
    if ok == 0 {
        return Err(codes::open_failed(
            "set_bounds",
            std::io::Error::last_os_error(),
        ));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[path = "native_move_macos.rs"]
mod macos;

#[cfg(target_os = "macos")]
fn set_bounds(window: &Window, origin: Point, size: PxSize) -> Result<(), SerializableError> {
    macos::set_bounds(window, origin, size)
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn set_bounds(window: &Window, origin: Point, size: PxSize) -> Result<(), SerializableError> {
    #[cfg(feature = "gui")]
    use tauri::{PhysicalSize, Size};
    window
        .set_size(Size::Physical(PhysicalSize::new(size.width, size.height)))
        .map_err(|error| codes::open_failed("set_size", error))?;
    set_position(window, origin)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moving_and_resizing_together_is_one_plan_and_moving_alone_stays_position_only() {
        let size = PxSize {
            width: 320,
            height: 480,
        };
        assert_eq!(move_plan(Some(size)), MovePlan::PositionAndSize);
        assert_eq!(move_plan(None), MovePlan::PositionOnly);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn set_window_pos_moves_and_sizes_without_reordering_or_activating() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
        };
        let flags = set_bounds_flags();
        assert_eq!(flags & SWP_NOZORDER, SWP_NOZORDER);
        assert_eq!(flags & SWP_NOACTIVATE, SWP_NOACTIVATE);
        assert_eq!(flags & (SWP_NOMOVE | SWP_NOSIZE), 0);
    }
}
