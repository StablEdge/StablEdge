//! 窗口吸附用的窗口快照（对齐稿 4.2）：按 Z 序从上到下枚举顶层窗口，取 DWM 的可见外框
//! （不含 Win10/11 的隐形缩放边），再按屏裁好、换成本屏坐标。
//!
//! 在覆盖层现身之后拍：此时本应用的窗口已按设置藏好，覆盖窗口自己按窗口类名滤掉；不占首帧时间。
//! 不算的窗口：不可见、最小化、被 DWM 隐身（别的虚拟桌面、挂起的 UWP）、工具窗（浮动条、托盘弹窗），
//! 以及桌面本身（Progman / WorkerW，空白处整屏吸附由引擎兜底）。

use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetWindowLongW, IsIconic, IsWindowVisible, GWL_EXSTYLE,
    WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
};

use super::constants::{CLASS_NAME_CAPACITY, DESKTOP_CLASS_NAMES, WINDOW_CLASS_NAME};
use crate::screen_capture::Monitor;
use crate::screenshot::engine::geometry::Rect;

/// 枚举回调里继续 / 停止。
const CONTINUE: BOOL = BOOL(1);

/// 每块屏的窗口外框（本屏物理坐标，Z 序从上到下）。枚举失败时每屏都是 `None`（不吸附）。
pub(super) fn snapshot(monitors: &[Monitor]) -> Vec<Option<Vec<Rect>>> {
    let mut frames: Vec<RECT> = Vec::new();
    // SAFETY: 回调只在 EnumWindows 返回前被同步调用；LPARAM 指向本栈帧里的 `frames`，期间不另借。
    let listed = unsafe {
        EnumWindows(
            Some(collect),
            LPARAM(std::ptr::from_mut(&mut frames) as isize),
        )
    };
    if let Err(error) = listed {
        tracing::debug!(%error, "screenshot window snapshot failed; snapping disabled");
        return vec![None; monitors.len()];
    }
    monitors
        .iter()
        .map(|monitor| {
            Some(
                frames
                    .iter()
                    .filter_map(|frame| local(*frame, monitor))
                    .collect(),
            )
        })
        .collect()
}

unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: lparam 是 `snapshot` 传进来的 `&mut Vec<RECT>`，EnumWindows 返回前一直有效。
    let frames = unsafe { &mut *(lparam.0 as *mut Vec<RECT>) };
    if let Some(frame) = frame_of(hwnd) {
        frames.push(frame);
    }
    CONTINUE
}

fn frame_of(hwnd: HWND) -> Option<RECT> {
    // SAFETY: 以下都是对枚举到的顶层窗口的只读查询；窗口随时可能消失，失败按「不算」处理。
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return None;
        }
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        // 叠加且点击穿透的窗口（显卡叠加层、录屏 / 游戏工具条）常盖住整块屏，算进来吸附就永远落在整屏。
        let overlay = WS_EX_LAYERED.0 | WS_EX_TRANSPARENT.0;
        let tool_or_overlay = ex_style & WS_EX_TOOLWINDOW.0 != 0 || ex_style & overlay == overlay;
        if tool_or_overlay || cloaked(hwnd) || skipped_class(hwnd) {
            return None;
        }
        let mut frame = RECT::default();
        let size = u32::try_from(std::mem::size_of::<RECT>()).unwrap_or_default();
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            std::ptr::from_mut(&mut frame).cast(),
            size,
        )
        .ok()?;
        (frame.right > frame.left && frame.bottom > frame.top).then_some(frame)
    }
}

fn cloaked(hwnd: HWND) -> bool {
    let mut value: u32 = 0;
    let size = u32::try_from(std::mem::size_of::<u32>()).unwrap_or_default();
    // SAFETY: 只写本地的 `value`，大小就是 DWORD。
    let read = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            std::ptr::from_mut(&mut value).cast(),
            size,
        )
    };
    read.is_ok() && value != 0
}

/// 覆盖层自己和桌面不算。
fn skipped_class(hwnd: HWND) -> bool {
    let mut buffer = [0u16; CLASS_NAME_CAPACITY];
    // SAFETY: 只写本地缓冲，长度由切片给出。
    let len = unsafe { GetClassNameW(hwnd, &mut buffer) };
    let Ok(len) = usize::try_from(len) else {
        return false;
    };
    let name = &buffer[..len.min(CLASS_NAME_CAPACITY)];
    // SAFETY: WINDOW_CLASS_NAME 是 w! 生成的静态 NUL 结尾字符串。
    let own = unsafe { WINDOW_CLASS_NAME.as_wide() };
    name == own
        || DESKTOP_CLASS_NAMES
            .iter()
            .any(|desktop| name.iter().copied().eq(desktop.encode_utf16()))
}

/// 虚拟桌面坐标的外框 → 和这块屏的交集（本屏坐标）；不相交返回 `None`。
fn local(frame: RECT, monitor: &Monitor) -> Option<Rect> {
    let width = i32::try_from(monitor.width).ok()?;
    let height = i32::try_from(monitor.height).ok()?;
    let left = frame.left.max(monitor.x);
    let top = frame.top.max(monitor.y);
    let right = frame.right.min(monitor.x + width);
    let bottom = frame.bottom.min(monitor.y + height);
    (right > left && bottom > top).then(|| Rect {
        x: left - monitor.x,
        y: top - monitor.y,
        width: right - left,
        height: bottom - top,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(x: i32, width: u32) -> Monitor {
        Monitor {
            x,
            y: 0,
            width,
            height: 1080,
            scale_factor: 1.0,
            primary: false,
        }
    }

    #[test]
    fn frames_are_cut_to_the_screen_and_made_local() {
        let frame = RECT {
            left: 1800,
            top: -20,
            right: 2100,
            bottom: 500,
        };
        let right = monitor(1920, 1920);
        assert_eq!(
            local(frame, &right),
            Some(Rect {
                x: 0,
                y: 0,
                width: 180,
                height: 500
            })
        );
        assert_eq!(local(frame, &monitor(4000, 1920)), None);
    }
}
