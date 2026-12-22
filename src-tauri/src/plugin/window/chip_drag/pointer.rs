//! 读系统光标、光标下最上层根窗口、主键与 Esc 状态。
//!
//! 坐标只认这里读到的值，不信插件报的：插件窗口里的 iframe 能伪造任意 pointer 事件，
//! 系统光标它改不了。
//!
//! domode 只做 Windows；macOS / Linux 的读光标与窗口层叠实现放在各自平台分支上做。

#[cfg(feature = "gui")]
use tauri::Window;

use super::geometry::{ClientArea, PhysicalPoint};
use crate::commands::error::SerializableError;

/// 一次读数。`top_root` 为光标下最上层窗口的根窗口句柄，读不到为 0。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PointerSnapshot {
    pub cursor: PhysicalPoint,
    pub top_root: usize,
    pub primary_down: bool,
    pub escape_down: bool,
}

/// 窗口客户区几何；任一项取不到返回 `None`（按「判断不了」处理）。
/// macOS 换算单位不同，见 `pointer_macos.rs`（mac 分支，保护清单 §62）。
#[cfg(target_os = "macos")]
pub(crate) fn client_area(window: &Window) -> Option<ClientArea> {
    imp::client_area(window)
}

/// 窗口客户区几何；任一项取不到返回 `None`（按「判断不了」处理）。
#[cfg(not(target_os = "macos"))]
pub(crate) fn client_area(window: &Window) -> Option<ClientArea> {
    let position = window.inner_position().ok()?;
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().ok()?;
    Some(ClientArea {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        scale,
    })
}

// macOS 实现（mac 分支，保护清单 §62）。
#[cfg(target_os = "macos")]
#[path = "pointer_macos.rs"]
mod imp;

// 其它平台（Linux）还没有实现：读光标即报不可用，SDK 降级为按钮。
#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    use super::{PointerSnapshot, SerializableError, Window};
    use crate::plugin::window::chip_drag::errors;

    pub(super) fn read() -> Result<PointerSnapshot, SerializableError> {
        Err(errors::pointer_unavailable("unsupported platform"))
    }

    pub(super) fn root_of(_window: &Window) -> usize {
        0
    }
}

#[cfg(windows)]
mod imp {
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VIRTUAL_KEY, VK_ESCAPE, VK_LBUTTON, VK_RBUTTON,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetAncestor, GetCursorPos, GetSystemMetrics, WindowFromPoint, GA_ROOT, SM_SWAPBUTTON,
    };

    use super::{PhysicalPoint, PointerSnapshot, SerializableError, Window};
    use crate::plugin::window::chip_drag::errors;

    /// `GetAsyncKeyState` 返回值最高位：此刻按着。
    const KEY_DOWN_MASK: u16 = 0x8000;

    fn key_down(key: VIRTUAL_KEY) -> bool {
        // SAFETY: 只读当前键盘状态，无指针参数。
        let state = unsafe { GetAsyncKeyState(i32::from(key.0)) };
        (state as u16) & KEY_DOWN_MASK != 0
    }

    /// 主键：用户在系统设置里互换了左右键时，主键是物理右键（`VK_LBUTTON` 映射的是物理左键）。
    fn primary_key() -> VIRTUAL_KEY {
        // SAFETY: 只读系统度量。
        let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0;
        if swapped {
            VK_RBUTTON
        } else {
            VK_LBUTTON
        }
    }

    pub(super) fn read() -> Result<PointerSnapshot, SerializableError> {
        let mut point = POINT::default();
        // SAFETY: `point` 是本栈上的有效可写 POINT。
        unsafe { GetCursorPos(&mut point) }.map_err(|_| errors::pointer_unavailable("cursor"))?;
        // SAFETY: 两个调用只读系统窗口树，不解引用句柄；没有窗口时返回空 HWND。
        let top_root = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
        Ok(PointerSnapshot {
            cursor: PhysicalPoint {
                x: point.x,
                y: point.y,
            },
            top_root: top_root.0 as usize,
            primary_down: key_down(primary_key()),
            escape_down: key_down(VK_ESCAPE),
        })
    }

    pub(super) fn root_of(window: &Window) -> usize {
        let Ok(hwnd) = window.hwnd() else {
            return 0;
        };
        // SAFETY: 只读窗口树；句柄失效时返回空 HWND，比较自然落到「判断不了」。
        let root = unsafe { GetAncestor(HWND(hwnd.0), GA_ROOT) };
        root.0 as usize
    }
}

/// 读一次光标；失败返回错误，调用方取消拖拽。
pub(crate) fn read() -> Result<PointerSnapshot, SerializableError> {
    imp::read()
}

/// 窗口的根窗口句柄；取不到为 0。
pub(crate) fn root_of(window: &Window) -> usize {
    imp::root_of(window)
}
