//! 窗口吸附用的窗口快照（同 Windows 的 `snap_win.rs`）：按 Z 序从上到下取屏上窗口的外框，
//! 再按屏裁好、换成本屏物理像素坐标。
//!
//! 在覆盖层现身之后拍：此时本应用的窗口已按设置藏好；覆盖层自己在屏保层（不是普通窗口层）被滤掉。
//! 只认普通窗口层（`layer == 0`）、不全透明的窗口：菜单栏、程序坞、输入法候选窗、通知等都不算，
//! 桌面本身由 `ExcludeDesktopElements` 排除（空白处整屏吸附由引擎兜底）。

use std::ffi::c_void;

use objc2_core_foundation::{CFDictionary, CFNumber, CFNumberType, CFString, CGRect};
use objc2_core_graphics::{
    kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer, CGRectMakeWithDictionaryRepresentation,
    CGWindowListCopyWindowInfo, CGWindowListOption,
};

use super::super::capture::Layout;
use crate::screen_capture::Monitor;
use crate::screenshot::engine::geometry::Rect;

/// 每块屏的窗口外框（本屏物理坐标，Z 序从上到下）。取不到窗口列表时每屏都是 `None`（不吸附）。
pub(super) fn snapshot(screens: &[(Layout, Monitor)]) -> Vec<Option<Vec<Rect>>> {
    let options =
        CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
    let Some(list) = CGWindowListCopyWindowInfo(options, 0) else {
        tracing::debug!("screenshot window snapshot failed; snapping disabled");
        return vec![None; screens.len()];
    };
    let mut frames = Vec::new();
    for index in 0..list.count() {
        // SAFETY: 下标在 count 之内；元素是 CGWindowListCopyWindowInfo 给的 CFDictionary。
        let raw = unsafe { list.value_at_index(index) };
        // SAFETY: 同上，列表在本函数内一直持有。
        let Some(dict) = (unsafe { raw.cast::<CFDictionary>().as_ref() }) else {
            continue;
        };
        if let Some(frame) = frame_of(dict) {
            frames.push(frame);
        }
    }
    screens
        .iter()
        .map(|(layout, monitor)| {
            Some(
                frames
                    .iter()
                    .filter_map(|frame| local(*frame, layout, monitor))
                    .collect(),
            )
        })
        .collect()
}

/// 一扇窗口的外框（CG 全局坐标，点）；不算的窗口返回 `None`。
fn frame_of(dict: &CFDictionary) -> Option<CGRect> {
    // SAFETY: 系统导出的常量键，进程存活期间有效。
    let (layer_key, alpha_key, bounds_key) =
        unsafe { (kCGWindowLayer, kCGWindowAlpha, kCGWindowBounds) };
    if number(dict, layer_key, CFNumberType::SInt64Type)? != 0.0 {
        return None;
    }
    if number(dict, alpha_key, CFNumberType::Float64Type).is_some_and(|alpha| alpha <= 0.0) {
        return None;
    }
    // SAFETY: 键是 CFString；值不存在时为空指针。
    let raw = unsafe { dict.value((bounds_key as *const CFString).cast()) };
    // SAFETY: kCGWindowBounds 的值是 CGRect 的字典表示。
    let bounds = unsafe { raw.cast::<CFDictionary>().as_ref() }?;
    let mut rect = CGRect::default();
    // SAFETY: 只写本地的 `rect`。
    let read = unsafe { CGRectMakeWithDictionaryRepresentation(Some(bounds), &mut rect) };
    (read && rect.size.width > 0.0 && rect.size.height > 0.0).then_some(rect)
}

/// 字典里的一个数值字段（按 `kind` 读出，统一成 f64）。
fn number(dict: &CFDictionary, key: &CFString, kind: CFNumberType) -> Option<f64> {
    // SAFETY: 键是 CFString；值不存在时为空指针。
    let raw = unsafe { dict.value((key as *const CFString).cast()) };
    // SAFETY: 这几个键的值都是 CFNumber。
    let value = unsafe { raw.cast::<CFNumber>().as_ref() }?;
    if kind == CFNumberType::Float64Type {
        let mut out = 0f64;
        // SAFETY: 只写本地的 f64。
        let ok = unsafe { value.value(kind, (&mut out as *mut f64).cast::<c_void>()) };
        return ok.then_some(out);
    }
    let mut out = 0i64;
    // SAFETY: 只写本地的 i64。
    let ok = unsafe { value.value(kind, (&mut out as *mut i64).cast::<c_void>()) };
    ok.then_some(out as f64)
}

/// 全局坐标（点）的外框 → 和这块屏的交集（本屏物理像素）；不相交返回 `None`。
fn local(frame: CGRect, layout: &Layout, monitor: &Monitor) -> Option<Rect> {
    let scale = f64::from(monitor.scale_factor);
    let origin = layout.bounds.origin;
    let to_px = |value: f64, base: f64| ((value - base) * scale).round() as i64;
    let left = to_px(frame.origin.x, origin.x).max(0);
    let top = to_px(frame.origin.y, origin.y).max(0);
    let right = to_px(frame.origin.x + frame.size.width, origin.x).min(i64::from(monitor.width));
    let bottom = to_px(frame.origin.y + frame.size.height, origin.y).min(i64::from(monitor.height));
    (right > left && bottom > top).then(|| Rect {
        x: left as i32,
        y: top as i32,
        width: (right - left) as i32,
        height: (bottom - top) as i32,
    })
}

#[cfg(test)]
mod tests {
    use objc2_core_foundation::{CGPoint, CGSize};

    use super::*;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> CGRect {
        CGRect::new(CGPoint::new(x, y), CGSize::new(width, height))
    }

    #[test]
    fn frames_are_cut_to_the_screen_and_scaled_to_pixels() {
        let layout = Layout {
            id: 2,
            bounds: rect(1440.0, 0.0, 1440.0, 900.0),
            pixels: (2880, 1800),
            main: false,
        };
        let monitor = Monitor {
            x: 1440,
            y: 0,
            width: 2880,
            height: 1800,
            scale_factor: 2.0,
            primary: false,
        };
        let frame = rect(1400.0, -10.0, 140.0, 300.0);
        assert_eq!(
            local(frame, &layout, &monitor),
            Some(Rect {
                x: 0,
                y: 0,
                width: 200,
                height: 580
            })
        );
        assert_eq!(local(rect(0.0, 0.0, 100.0, 100.0), &layout, &monitor), None);
    }

    #[test]
    fn the_snapshot_has_one_entry_per_screen() {
        let layouts = super::super::super::capture::layout().unwrap();
        let screens: Vec<_> = layouts
            .iter()
            .map(|layout| {
                let monitor = super::super::super::capture::monitor_of(
                    layout,
                    layout.pixels.0,
                    layout.pixels.1,
                )
                .unwrap();
                (*layout, monitor)
            })
            .collect();
        assert_eq!(snapshot(&screens).len(), screens.len());
    }
}
