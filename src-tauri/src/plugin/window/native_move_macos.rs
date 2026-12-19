//! macOS：插件窗口位置和大小一次改完（保护清单 §94）。
//!
//! tao 的 `set_size` / `set_position` 各自往主队列投一次 `setContentSize:` / `setFrameTopLeftPoint:`，
//! 两次之间可能出一帧「左上角不动、往右下长」，锚在右下角的内容（桌宠）就闪一下。
//! 这里按 tao 完全相同的换算算出目标 frame，在主队列上一次 `setFrame:display:` 设好：
//!
//! - 物理像素 → 逻辑点：除以窗口**当前**的 `backingScaleFactor`（tao `set_outer_position` /
//!   `set_inner_size` 同口径）；
//! - 大小是内容区大小（tao `set_inner_size` 语义），经 `frameRectForContentRect:` 换成 frame 大小；
//!   插件窗口无边框时两者相同；
//! - 左上原点 → AppKit 左下原点：用主屏高度（`CGDisplayPixelsHigh(CGMainDisplayID())`，与 tao
//!   `util::window_position` 相同）翻转，多屏时 y 可以为负或超过主屏高度，AppKit 全局坐标照样认。
//!
//! 投递走 `DispatchQueue::main().exec_async`，与 tao 的异步设置同一条队列，先后次序不乱。
//! 主线程上拿不到 NSWindow（窗口已关）时退回 tao 的两步写法。

use super::super::geometry::{Point, Size as PxSize};
use crate::commands::error::SerializableError;
use dispatch2::DispatchQueue;
use objc2_app_kit::NSWindow;
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use tauri::{PhysicalPosition, PhysicalSize, Position, Size, Window};

const LOG_TARGET: &str = "stabledge::plugin_window";

/// 左上原点的 frame（逻辑点）→ AppKit 左下原点的 frame 原点。
pub(super) fn bottom_left_origin(
    top_left_x: f64,
    top_left_y: f64,
    frame_height: f64,
    main_display_height: f64,
) -> (f64, f64) {
    (top_left_x, main_display_height - top_left_y - frame_height)
}

/// 物理像素 → 逻辑点；缩放异常（≤0 / NaN）时按 1 处理，免得算出无穷大的 frame。
pub(super) fn to_logical(value: f64, scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 {
        value / scale
    } else {
        value
    }
}

pub(super) fn set_bounds(
    window: &Window,
    origin: Point,
    size: PxSize,
) -> Result<(), SerializableError> {
    let target = window.clone();
    DispatchQueue::main().exec_async(move || {
        if !apply_frame(&target, origin, size) {
            fallback_two_steps(&target, origin, size);
        }
    });
    Ok(())
}

/// 在主线程上一次设好 frame；拿不到 NSWindow 返回 false。
fn apply_frame(window: &Window, origin: Point, size: PxSize) -> bool {
    let Ok(ptr) = window.ns_window() else {
        return false;
    };
    if ptr.is_null() {
        return false;
    }
    // SAFETY: 本闭包由主队列执行（主线程）；ptr 是存活 tauri 窗口的 NSWindow（刚在主线程上取到，
    // 期间窗口不会被释放），只在本函数内借用。
    let ns_window: &NSWindow = unsafe { &*ptr.cast::<NSWindow>() };

    let scale = ns_window.backingScaleFactor();
    let content = CGRect::new(
        CGPoint::new(0.0, 0.0),
        CGSize::new(
            to_logical(f64::from(size.width), scale),
            to_logical(f64::from(size.height), scale),
        ),
    );
    let frame_size = ns_window.frameRectForContentRect(content).size;
    let main_height =
        objc2_core_graphics::CGDisplayPixelsHigh(objc2_core_graphics::CGMainDisplayID()) as f64;
    let (x, y) = bottom_left_origin(
        to_logical(f64::from(origin.x), scale),
        to_logical(f64::from(origin.y), scale),
        frame_size.height,
        main_height,
    );
    ns_window.setFrame_display(CGRect::new(CGPoint::new(x, y), frame_size), true);
    true
}

/// 退路：tao 的两步写法（与改动前相同）。
fn fallback_two_steps(window: &Window, origin: Point, size: PxSize) {
    let resized = window.set_size(Size::Physical(PhysicalSize::new(size.width, size.height)));
    let moved = window.set_position(Position::Physical(PhysicalPosition::new(
        origin.x, origin.y,
    )));
    if let Err(error) = resized.and(moved) {
        tracing::warn!(
            target: LOG_TARGET,
            label = window.label(),
            %error,
            "plugin window set_bounds fallback failed"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flips_top_left_to_appkit_bottom_left() {
        // 主屏高 900：左上 (100, 50) 的 200 高窗口，AppKit 原点 y = 900 - 50 - 200。
        assert_eq!(
            bottom_left_origin(100.0, 50.0, 200.0, 900.0),
            (100.0, 650.0)
        );
        // 主屏上方的副屏（tao 坐标 y 为负）：AppKit y 超过主屏高度。
        assert_eq!(bottom_left_origin(0.0, -400.0, 300.0, 900.0), (0.0, 1000.0));
    }

    #[test]
    fn physical_to_logical_divides_by_backing_scale() {
        assert_eq!(to_logical(640.0, 2.0), 320.0);
        assert_eq!(to_logical(640.0, 1.0), 640.0);
        assert_eq!(to_logical(640.0, 0.0), 640.0);
        assert_eq!(to_logical(640.0, f64::NAN), 640.0);
    }
}
