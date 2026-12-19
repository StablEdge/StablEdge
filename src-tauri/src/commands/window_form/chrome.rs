//! 岛形态下抑制原生窗口装饰。**只有 macOS 需要这一步。**
//!
//! 岛不是第二个窗口，而是主窗口本身缩成小球（见 [`super`]）。Windows 主窗口本来就是
//! `decorations: false` 的无边框窗口，缩小后天然只剩一颗球；macOS 分支为了要系统原生的
//! 红绿灯，主窗口是 `decorations: true` + `titleBarStyle: Overlay`，缩小后红绿灯和 titled
//! 窗口的背景色会一起跟过去——桌面上就是一个带三颗灯的深色圆角小方块，而不是一颗球。
//!
//! 所以进岛时把这三样按下去、出岛时原样恢复：
//!
//! - 三颗标准窗口按钮隐藏（岛的关闭 / 回工作区由前端胶囊自己的按钮和双击手势负责）；
//! - 窗口设为非不透明且背景色置 `clearColor`——`transparent: true` 只保证 WebView 本身
//!   透明，titled 窗口仍会绘制自己的 `windowBackgroundColor`，就是那个深色圆角框。
//!
//! 不动 `styleMask`（即不调 `set_decorations(false)`）：那会连 `Overlay` 标题栏样式一起
//! 拆掉，出岛时得重新拼回 `fullSizeContentView` + 透明标题栏，红绿灯位置容易走样。隐藏
//! 按钮 + 透明背景已经足够，而且是可逆的。

use tauri::Window;

/// 进岛 / 出岛时切换原生装饰的抑制状态。非 macOS 平台为 no-op。
#[cfg(target_os = "macos")]
pub(super) fn set_suppressed(window: &Window, suppressed: bool) {
    let window = window.clone();
    // AppKit 只能在主线程碰；命令跑在异步运行时线程上。
    let dispatched = window.clone().run_on_main_thread(move || {
        apply_on_main_thread(&window, suppressed);
    });
    if let Err(error) = dispatched {
        tracing::warn!(
            target: "window_form",
            %error,
            suppressed,
            "dispatch native chrome suppression failed"
        );
    }
}

#[cfg(target_os = "macos")]
fn apply_on_main_thread(window: &Window, suppressed: bool) {
    use objc2_app_kit::{NSColor, NSWindow, NSWindowButton};

    let Ok(ptr) = window.ns_window() else {
        return;
    };
    if ptr.is_null() {
        return;
    }
    // SAFETY: `ns_window` 交出的是该 tauri 窗口存活的 NSWindow；本函数只在主线程跑。
    let ns: &NSWindow = unsafe { &*ptr.cast::<NSWindow>() };

    for button in [
        NSWindowButton::CloseButton,
        NSWindowButton::MiniaturizeButton,
        NSWindowButton::ZoomButton,
    ] {
        if let Some(view) = ns.standardWindowButton(button) {
            view.setHidden(suppressed);
        }
    }

    let color = if suppressed {
        NSColor::clearColor()
    } else {
        NSColor::windowBackgroundColor()
    };
    ns.setOpaque(!suppressed);
    ns.setBackgroundColor(Some(&color));
}

/// 见 [`set_suppressed`]（macOS 版）：其它平台主窗口本就无系统装饰，无需抑制。
#[cfg(not(target_os = "macos"))]
pub(super) fn set_suppressed(_window: &Window, _suppressed: bool) {}
