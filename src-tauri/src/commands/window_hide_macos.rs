//! macOS 专属：隐藏窗口前先退出原生全屏（保护清单 §67）。
//!
//! 全屏窗口独占一个桌面空间（Space）。直接 `orderOut:` 只把窗口藏起来，空间还在，
//! 系统停在一个黑屏的全屏空间里。红灯（关闭策略「托盘」）、菜单栏托盘左键、
//! `window_hide_to_tray` 都会隐藏窗口，所以统一走这里：窗口在全屏时先 `set_fullscreen(false)`，
//! 等 AppKit 退出全屏的动画结束（`styleMask` 不再带 FullScreen）再隐藏。
//!
//! tao 的 `set_fullscreen(false)` 立即把自身状态清成「非全屏」，退出动画却是异步的，
//! 所以等待时读 NSWindow 的 `styleMask`，不读 `is_fullscreen()`。

use objc2::{msg_send, runtime::AnyObject};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::Window;

const LOG_TARGET: &str = "window_hide";
/// `NSWindowStyleMaskFullScreen`。
const STYLE_MASK_FULL_SCREEN: usize = 1 << 14;
const POLL_INTERVAL: Duration = Duration::from_millis(50);
/// 退出全屏动画一般 0.5–1 秒；超过这个时间也照样隐藏，不让窗口一直留着。
const MAX_WAIT: Duration = Duration::from_secs(3);
/// `styleMask` 清掉后空间切回桌面还有一小段收尾，稍等再隐藏。
const SETTLE: Duration = Duration::from_millis(150);

/// 读 NSWindow 的 `styleMask` 是否带 FullScreen；只能在主线程调用。
fn style_is_fullscreen(window: &Window) -> Option<bool> {
    let ptr = window.ns_window().ok()?;
    if ptr.is_null() {
        return None;
    }
    // SAFETY: ptr 是存活 tauri 窗口的 NSWindow，在主线程上访问；styleMask 是 NSUInteger。
    let mask: usize = unsafe {
        let ns_window: &AnyObject = &*ptr.cast::<AnyObject>();
        msg_send![ns_window, styleMask]
    };
    Some(mask & STYLE_MASK_FULL_SCREEN != 0)
}

/// 从后台线程查询主线程上的全屏状态。
fn query_fullscreen(window: &Window) -> Option<bool> {
    let (tx, rx) = mpsc::channel();
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(style_is_fullscreen(&target));
        })
        .ok()?;
    rx.recv_timeout(Duration::from_secs(1)).ok().flatten()
}

fn hide_now(window: &Window) {
    if let Err(error) = window.hide() {
        tracing::warn!(target: LOG_TARGET, %error, label = window.label(), "hide window failed");
    }
}

/// 隐藏窗口；全屏时先退出全屏，动画结束后再隐藏（后台线程等待，调用方不阻塞）。
pub(crate) fn hide_window(window: &Window) -> tauri::Result<()> {
    if !window.is_fullscreen().unwrap_or(false) {
        return window.hide();
    }
    window.set_fullscreen(false)?;
    let target = window.clone();
    std::thread::spawn(move || {
        let started = Instant::now();
        loop {
            std::thread::sleep(POLL_INTERVAL);
            if query_fullscreen(&target) != Some(true) || started.elapsed() >= MAX_WAIT {
                break;
            }
        }
        std::thread::sleep(SETTLE);
        tracing::info!(
            target: LOG_TARGET,
            label = target.label(),
            waited_ms = started.elapsed().as_millis() as u64,
            "hide after leaving fullscreen"
        );
        hide_now(&target);
    });
    Ok(())
}
