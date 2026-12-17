//! 主窗口子视图（网页标签、取 Cookie 和清浏览数据用的隐藏视图）的创建和摆放。
//!
//! Windows、macOS 上 Tauri 的 `Window::add_child` / `Webview::set_bounds` 按坐标摆放，这里原样转过去。
//! Linux 上 tauri-runtime-wry 把子视图一律 `pack_start` 进窗口的竖排容器，`set_bounds` 对这种容器
//! 不起作用（tauri-runtime-wry 2.10.1 `lib.rs` 5020 行；wry 0.54.4 `webkitgtk/mod.rs` 597、853 行；
//! 2.12.3 / 0.57.1 仍是同样写法），子视图会排到主界面下方、显隐时挤占主界面。Linux 上因此改由
//! [`gtk_stack`] 把子视图挪进叠放容器，位置和大小自己管；显示、隐藏仍用 Tauri 的 `show` / `hide`。
//! 从不显示的隐藏视图（[`add_hidden_child`]）例外：留在竖排容器里藏着，不进叠放容器。
//! 进叠放容器的子视图在 Linux 上还垫一层不透明底色（[`backdrop`]），没加载文档时不透出桌面。

use tauri::webview::WebviewBuilder;
use tauri::{PhysicalPosition, PhysicalSize, Rect, Webview, Window, Wry};

#[cfg(any(target_os = "linux", test))]
mod backdrop;
#[cfg(target_os = "linux")]
mod gtk_stack;

#[cfg(target_os = "linux")]
const LOG_TARGET: &str = "stabledge::child_webview";

/// GTK 给不出缩放倍数时按 1 倍算。
#[cfg(any(target_os = "linux", test))]
const MIN_SCALE_FACTOR: i32 = 1;
/// 子视图最小边长（GTK 逻辑像素）：给 0 会让 GTK 报分配尺寸非法。
#[cfg(any(target_os = "linux", test))]
const MIN_SLOT_EDGE: i32 = 1;

/// 子视图在主界面视图坐标系里的位置和大小，单位是 GTK 逻辑像素。
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Slot {
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) width: i32,
    pub(crate) height: i32,
}

#[cfg(any(target_os = "linux", test))]
impl Slot {
    /// 前端按主界面视图自己的 `devicePixelRatio` 下发物理像素；GTK 的分配用逻辑像素，
    /// 两者之间就是部件的整数缩放倍数。
    pub(crate) fn from_rect(rect: &Rect, scale_factor: i32) -> Self {
        let scale = f64::from(scale_factor.max(MIN_SCALE_FACTOR));
        let position = rect.position.to_logical::<i32>(scale);
        let size = rect.size.to_logical::<i32>(scale);
        Self {
            x: position.x,
            y: position.y,
            width: size.width.max(MIN_SLOT_EDGE),
            height: size.height.max(MIN_SLOT_EDGE),
        }
    }
}

/// 建一个显示着的子视图，摆在 `position` / `size`。
pub(crate) fn add_child(
    window: &Window,
    builder: WebviewBuilder<Wry>,
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) -> tauri::Result<Webview> {
    #[cfg(target_os = "linux")]
    {
        gtk_stack::build(window, builder, position, size, true)
    }
    #[cfg(not(target_os = "linux"))]
    {
        window.add_child(builder, position, size)
    }
}

/// 建一个不显示的子视图（只借它的数据目录做事）。
///
/// Linux 上：建之前关掉「建好即抢键盘焦点」（tauri 默认 `focus: true`，wry 建好就 `grab_focus`，
/// 藏起来以后焦点也还不回主界面）；建好和藏起来在主线程同一次回调里完成，中间不画出一帧；
/// 不进叠放容器，主界面视图不为它重挂。之后不能再对它 `show` / `set_bounds`。
pub(crate) fn add_hidden_child(
    window: &Window,
    builder: WebviewBuilder<Wry>,
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) -> tauri::Result<Webview> {
    #[cfg(target_os = "linux")]
    {
        gtk_stack::build_hidden(window, builder.focused(false), position, size)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let webview = window.add_child(builder, position, size)?;
        let _ = webview.hide();
        Ok(webview)
    }
}

/// 子视图的 WebKit 底色改了以后，让 Linux 上的垫底跟着重画（见 [`backdrop`]）。
#[cfg(target_os = "linux")]
pub(crate) fn refresh_backdrop(webview: &Webview) -> tauri::Result<()> {
    backdrop::refresh(webview)
}

/// 重新摆放子视图。
pub(crate) fn set_bounds(webview: &Webview, rect: Rect) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    {
        gtk_stack::set_bounds(webview, rect)
    }
    #[cfg(not(target_os = "linux"))]
    {
        webview.set_bounds(rect)
    }
}

#[cfg(test)]
mod tests;
