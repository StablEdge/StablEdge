//! 框选窗口：每块显示器一个（WebView2 一个窗口只有一个 DPI，横跨不同缩放的屏会糊、坐标对不上）。
//!
//! 无边框、置顶、不进任务栏、先隐藏；按显示器物理坐标铺满，全部画好首帧后一起显示。
//! 加载应用前端（`App.tsx` 按 label 前缀分到框选界面），同 `focus-picker-*` 一样没有 capability，
//! 只能调 guard 白名单里的命令；`overlay_active` 经它 bootstrap 时交来的通道推送。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};

use tauri::ipc::Channel;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder, Window,
    WindowEvent,
};

use super::constants::OVERLAY_TITLE;
use super::session::overlay_label;
use crate::screen_capture::Monitor;
use crate::screenshot::types::ScreenshotEvent;

/// 框选窗口 label → 它交来的事件通道。
static CHANNELS: LazyLock<Mutex<HashMap<String, Channel<ScreenshotEvent>>>> =
    LazyLock::new(Mutex::default);

fn channels() -> MutexGuard<'static, HashMap<String, Channel<ScreenshotEvent>>> {
    CHANNELS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 冻结帧 BGRA → RGBA：账本存的是原生层要的 BGRA，只有这个 WebView 框选界面要 RGBA（0.4.7 一起删）。
pub(super) fn bgra_to_rgba(bgra: &[u8]) -> Vec<u8> {
    const BYTES_PER_PIXEL: usize = 4;
    const BLUE: usize = 0;
    const RED: usize = 2;
    let mut rgba = bgra.to_vec();
    for pixel in rgba.chunks_exact_mut(BYTES_PER_PIXEL) {
        pixel.swap(BLUE, RED);
    }
    rgba
}

/// 隐藏建窗并铺到显示器上。用户自己关掉（Alt+F4）按取消整次会话处理。
/// 默认走原生覆盖层（`native`），这里只在退路开关打开时用；0.4.7 和 WebView 框选界面一起删。
pub(crate) fn open(
    app: &AppHandle,
    session_id: &str,
    index: usize,
    monitor: Monitor,
) -> Result<(), String> {
    let label = overlay_label(session_id, index);
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::default())
        .title(OVERLAY_TITLE)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .focused(true)
        .visible(false)
        .build()
        .map_err(|error| error.to_string())?;
    // 按 label 取 `Window`（注入守卫：不按 label 取 `WebviewWindow`）；刚建好的窗口一定取得到。
    if let Some(placed) = app.get_window(&label) {
        place(&placed, monitor);
    }
    let events_app = app.clone();
    let session = session_id.to_owned();
    window.on_window_event(move |event| match event {
        // 跨 DPI 移屏后系统会按新屏缩放改一次尺寸；排到这条事件处理完之后再按物理尺寸校正。
        WindowEvent::ScaleFactorChanged { .. } => {
            let placing = events_app.clone();
            let label = label.clone();
            let queued = events_app.run_on_main_thread(move || {
                if let Some(window) = placing.get_window(&label) {
                    place(&window, monitor);
                }
            });
            if let Err(error) = queued {
                tracing::debug!(%error, "screenshot overlay re-placement not queued");
            }
        }
        WindowEvent::CloseRequested { .. } => super::flow::on_overlay_closed(&events_app, &session),
        WindowEvent::Destroyed => {
            channels().remove(&label);
        }
        _ => {}
    });
    Ok(())
}

/// 先移到目标屏再定尺寸，最后再按物理坐标校正一次（移屏时系统按新屏缩放改过尺寸）。
fn place(window: &Window, monitor: Monitor) {
    let position = PhysicalPosition::new(monitor.x, monitor.y);
    let size = PhysicalSize::new(monitor.width, monitor.height);
    let placed = window
        .set_position(position)
        .and_then(|()| window.set_size(size))
        .and_then(|()| window.set_position(position));
    if let Err(error) = placed {
        tracing::warn!(%error, "screenshot overlay not placed on its monitor");
    }
}

/// 物理坐标 `point` 落在哪块屏上；都不在（光标取不到等）时用主屏，再不行用第一块。
pub(crate) fn monitor_under(point: Option<(f64, f64)>, monitors: &[Monitor]) -> usize {
    let contains = |m: &Monitor, (x, y): (f64, f64)| {
        x >= f64::from(m.x)
            && y >= f64::from(m.y)
            && x < f64::from(m.x) + f64::from(m.width)
            && y < f64::from(m.y) + f64::from(m.height)
    };
    point
        .and_then(|point| monitors.iter().position(|m| contains(m, point)))
        .or_else(|| monitors.iter().position(|m| m.primary))
        .unwrap_or(0)
}

/// 全部画好后一起显示，焦点给光标所在那块屏（键盘 Esc / Enter 落在那里）。
pub(crate) fn show_all(app: &AppHandle, labels: &[String], focus_index: usize) {
    for label in labels {
        if let Some(window) = app.get_window(label) {
            if let Err(error) = window.show() {
                tracing::warn!(%error, %label, "screenshot overlay not shown");
            }
        }
    }
    raise(app, labels.get(focus_index));
}

/// 已有会话时再触发：把框选窗口提到前面。
pub(crate) fn raise(app: &AppHandle, label: Option<&String>) {
    let Some(window) = label.and_then(|label| app.get_window(label)) else {
        return;
    };
    if window.is_visible().unwrap_or(false) {
        if let Err(error) = window.set_focus() {
            tracing::debug!(%error, "screenshot overlay not focused");
        }
    }
}

/// 关窗（会话结束、迟到的框选窗口）。窗口已经没了什么都不做。
pub(crate) fn close(app: &AppHandle, label: &str) {
    channels().remove(label);
    if let Some(window) = app.get_window(label) {
        if let Err(error) = window.destroy() {
            tracing::debug!(%error, %label, "screenshot overlay destroy failed");
        }
    }
}

pub(crate) fn close_all(app: &AppHandle, labels: &[String]) {
    for label in labels {
        close(app, label);
    }
}

/// 记下框选窗口 bootstrap 时交来的事件通道（窗口重载后再交一次会替换旧的）。
pub(crate) fn register_channel(label: &str, channel: Channel<ScreenshotEvent>) {
    channels().insert(label.to_owned(), channel);
}

/// 给本会话的框选窗口推一条事件；窗口没交通道（还没 bootstrap）就跳过。
pub(crate) fn send_to_overlays(labels: &[String], event: &ScreenshotEvent) {
    let channels = channels();
    for label in labels {
        if let Some(channel) = channels.get(label) {
            if let Err(error) = channel.send(event.clone()) {
                tracing::debug!(%error, %label, "screenshot overlay event not delivered");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(x: i32, primary: bool) -> Monitor {
        Monitor {
            x,
            y: 0,
            width: 1920,
            height: 1080,
            scale_factor: 1.0,
            primary,
        }
    }

    #[test]
    fn picks_the_monitor_under_the_cursor_including_negative_coordinates() {
        let monitors = [monitor(0, true), monitor(-1920, false)];
        assert_eq!(monitor_under(Some((100.0, 10.0)), &monitors), 0);
        assert_eq!(monitor_under(Some((-5.0, 10.0)), &monitors), 1);
        assert_eq!(monitor_under(Some((1920.0, 10.0)), &monitors), 0);
        assert_eq!(
            monitor_under(None, &[monitor(-1920, false), monitor(0, true)]),
            1
        );
        assert_eq!(monitor_under(None, &[]), 0);
    }
}
