//! macOS 的读光标与窗口层叠（mac 分支，保护清单 §62；domode 的 `pointer.rs` 只做 Windows）。
//!
//! - 光标：CoreGraphics `CGEventGetLocation(CGEventCreate(NULL))`，全局坐标、原点在主显示器
//!   左上角、单位是点（逻辑像素）。和 Tao 的 `inner_position`（同样以主显示器左上为原点的点，
//!   再乘窗口缩放比）同一坐标系。
//! - 单位：mac 上光标与客户区都按「全局点 × [`MAC_COORD_SCALE`]」表示，客户区的 `scale` 也填
//!   这个常数，`viewport_point` 除回去就是 CSS 逻辑像素。不用各窗口自己的缩放比：光标读数不属于
//!   任何窗口，两块缩放比不同的屏之间按物理像素会对不上；点坐标在 mac 上本来就是全局统一的。
//! - 光标下最上层窗口：`+[NSWindow windowNumberAtPoint:belowWindowWithWindowNumber:0]`（跨应用，
//!   Cocoa 坐标，原点在主显示器左下），本应用窗口用 `-[NSWindow windowNumber]` 比对。
//! - 主键：`CGEventSourceButtonState(左键)`；系统里交换了左右键时 mac 在更底层换，左键即主键。
//! - Esc：`CGEventSourceKeyState(kVK_Escape)`。（推测）不需要输入监控授权；读不到只是按 Esc
//!   取消不灵，不影响松手结束。

use std::ffi::c_void;

use objc2::runtime::AnyObject;
use objc2::{class, msg_send};
use objc2_foundation::NSPoint;
use tauri::Window;

use super::super::geometry::{ClientArea, PhysicalPoint};
use super::PointerSnapshot;
use crate::commands::error::SerializableError;
use crate::plugin::window::chip_drag::errors;

/// mac 上坐标的放大倍数：点 × 2 存进整数，保留半个点的精度；落在 geometry 认可的缩放比区间内。
const MAC_COORD_SCALE: f64 = 2.0;
/// `kCGEventSourceStateCombinedSessionState`。
const COMBINED_SESSION_STATE: i32 = 0;
/// `kCGMouseButtonLeft`。
const MOUSE_BUTTON_LEFT: u32 = 0;
/// `kVK_Escape`。
const KEY_CODE_ESCAPE: u16 = 0x35;

#[repr(C)]
#[derive(Clone, Copy)]
struct CgPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CgSize {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CgRect {
    origin: CgPoint,
    size: CgSize,
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventCreate(source: *const c_void) -> *mut c_void;
    fn CGEventGetLocation(event: *mut c_void) -> CgPoint;
    fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
    fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
    fn CGMainDisplayID() -> u32;
    fn CGDisplayBounds(display: u32) -> CgRect;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: *const c_void);
}

fn to_units(value: f64) -> i32 {
    (value * MAC_COORD_SCALE).round() as i32
}

/// 光标的全局点坐标（原点主显示器左上）。
fn cursor_points() -> Option<CgPoint> {
    // SAFETY: 传 NULL 事件源是文档允许的；返回的事件归我们所有，读完即释放。
    unsafe {
        let event = CGEventCreate(std::ptr::null());
        if event.is_null() {
            return None;
        }
        let point = CGEventGetLocation(event);
        CFRelease(event as *const c_void);
        Some(point)
    }
}

/// 光标下最上层窗口的 windowNumber；读不到为 0。
fn window_number_at(point: CgPoint) -> usize {
    // SAFETY: CGDisplayBounds / CGMainDisplayID 只读显示器信息，线程安全。
    let main_height = unsafe { CGDisplayBounds(CGMainDisplayID()) }.size.height;
    let cocoa = NSPoint::new(point.x, main_height - point.y);
    // SAFETY: 类方法只查询窗口服务器，参数为值类型；below 传 0 表示从最上层开始。
    let number: isize = unsafe {
        msg_send![class!(NSWindow), windowNumberAtPoint: cocoa, belowWindowWithWindowNumber: 0isize]
    };
    usize::try_from(number).unwrap_or(0)
}

pub(super) fn read() -> Result<PointerSnapshot, SerializableError> {
    let point = cursor_points().ok_or_else(|| errors::pointer_unavailable("cursor"))?;
    // SAFETY: 两个调用只读当前输入状态，无指针参数。
    let (primary_down, escape_down) = unsafe {
        (
            CGEventSourceButtonState(COMBINED_SESSION_STATE, MOUSE_BUTTON_LEFT),
            CGEventSourceKeyState(COMBINED_SESSION_STATE, KEY_CODE_ESCAPE),
        )
    };
    Ok(PointerSnapshot {
        cursor: PhysicalPoint {
            x: to_units(point.x),
            y: to_units(point.y),
        },
        top_root: window_number_at(point),
        primary_down,
        escape_down,
    })
}

pub(super) fn root_of(window: &Window) -> usize {
    let Ok(ns_window) = window.ns_window() else {
        return 0;
    };
    if ns_window.is_null() {
        return 0;
    }
    // SAFETY: `ns_window` 是 Tauri 持有的有效 NSWindow 指针，窗口存活期间有效；只读 windowNumber。
    let number: isize = unsafe {
        let object = &*(ns_window as *const AnyObject);
        msg_send![object, windowNumber]
    };
    usize::try_from(number).unwrap_or(0)
}

/// 客户区：换回全局点再乘 [`MAC_COORD_SCALE`]，与 [`read`] 的光标同单位。
pub(super) fn client_area(window: &Window) -> Option<ClientArea> {
    let scale = window.scale_factor().ok()?;
    let position = window.inner_position().ok()?.to_logical::<f64>(scale);
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    Some(ClientArea {
        x: to_units(position.x),
        y: to_units(position.y),
        width: u32::try_from(to_units(size.width)).ok()?,
        height: u32::try_from(to_units(size.height)).ok()?,
        scale: MAC_COORD_SCALE,
    })
}
