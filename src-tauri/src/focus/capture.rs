//! 锁定目标的枚举与取帧：一扇或几扇应用窗口，或者整块显示器。
//!
//! 窗口取帧用 `PrintWindow(PW_RENDERFULLCONTENT)` 直接让窗口把自己画进内存位图，被别的窗口
//! 挡住、被拖到屏幕边缘都不影响；最小化的窗口没有可画的内容，取帧会失败，枚举时标出来让界面
//! 提示。显示器取帧走与 `take_screenshot` 相同的 `crate::screen_capture`。
//!
//! 自己的窗口不出现在列表里：agent 的回复会让本应用的画面变化，锁定它等于自己触发自己。
//!
//! 枚举与取帧只在 `focus-screen` 特性下编译；没开时（纯终端宿主）只剩目标的类型。

#[cfg(all(target_os = "macos", feature = "focus-screen"))]
mod macos;
#[cfg(all(target_os = "windows", feature = "focus-screen"))]
mod win32;

#[cfg(feature = "focus-screen")]
use crate::screen_capture::{self, ScreenCaptureError};
use serde::{Deserialize, Serialize};

/// 一扇可以锁定的应用窗口。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct WindowInfo {
    /// 顶层窗口句柄。只在本次开机、窗口没关之前有效。
    pub hwnd: i64,
    pub title: String,
    /// 进程可执行文件名，例如 `WindowsTerminal.exe`。
    pub process_name: String,
    pub pid: u32,
    pub width: i32,
    pub height: i32,
    /// 最小化的窗口取不到画面。
    pub minimized: bool,
}

/// 一块可以锁定的显示器。
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct DisplayInfo {
    /// 与 `take_screenshot` 的 `monitor_index` 同一套序号。
    pub index: u32,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f32,
    pub primary: bool,
}

/// 锁定的是什么。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FocusTarget {
    Window { hwnd: i64 },
    Display { index: u32 },
}

/// 取帧失败的原因。盯梢循环对三种情况的处理不同。
#[cfg(feature = "focus-screen")]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaptureError {
    /// 窗口关了、显示器拔了：目标不会回来，停止盯梢。
    Gone(String),
    /// 窗口最小化：暂时没有画面，还原后会恢复。
    Hidden,
    /// 其它失败（系统调用出错）。
    Failed(String),
}

#[cfg(feature = "focus-screen")]
impl std::fmt::Display for CaptureError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Gone(reason) | Self::Failed(reason) => f.write_str(reason),
            Self::Hidden => f.write_str("窗口已最小化，取不到画面；把它还原后会自动继续"),
        }
    }
}

/// 当前可以锁定的应用窗口（按 Z 序，最上面的在前）。Windows、macOS 以外的平台为空。
#[cfg(feature = "focus-screen")]
pub fn list_windows() -> Vec<WindowInfo> {
    #[cfg(target_os = "windows")]
    {
        win32::list_windows(std::process::id())
    }
    #[cfg(target_os = "macos")]
    {
        macos::list_windows(std::process::id())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        Vec::new()
    }
}

/// 屏幕上一块矩形：虚拟桌面上的物理像素（与 [`DisplayInfo`] 同一套坐标），右、下边不含。
#[cfg(feature = "focus-screen")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScreenRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// 当前可见、没有最小化的顶层窗口里，句柄（或所有者链根窗口）在 `hwnds` 里、或所属进程在 `pids`
/// 里的那些在屏幕上的位置（含它们的对话框与工具窗）。终端版盯显示器时把它们当蒙版，免得自己的
/// 输出触发自己。非 Windows 平台为空。
#[cfg(feature = "focus-screen")]
pub fn visible_window_rects(
    hwnds: &std::collections::HashSet<i64>,
    pids: &std::collections::HashSet<u32>,
) -> Vec<ScreenRect> {
    #[cfg(target_os = "windows")]
    {
        win32::visible_window_rects(hwnds, pids)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (hwnds, pids);
        Vec::new()
    }
}

/// 窗口所属进程；窗口不在了或查不到为 0。非 Windows 为 0。
#[cfg(feature = "focus-screen")]
pub fn window_process_id(hwnd: i64) -> u32 {
    #[cfg(target_os = "windows")]
    {
        win32::window_process_id(hwnd)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = hwnd;
        0
    }
}

/// 窗口所有者链的根窗口（`GetAncestor(GA_ROOTOWNER)`，没有所有者的就是它自己）。伪控制台里
/// `GetConsoleWindow` 拿到的是一扇看不见的伪窗口，终端宿主把它挂在自己窗口下，根窗口才是用户
/// 看到的终端主窗。窗口不在了或查不到为 `None`；非 Windows 为 `None`。
#[cfg(feature = "focus-screen")]
pub fn root_owner_window(hwnd: i64) -> Option<i64> {
    #[cfg(target_os = "windows")]
    {
        win32::root_owner_window(hwnd)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = hwnd;
        None
    }
}

/// 当前的显示器。
#[cfg(feature = "focus-screen")]
pub fn list_displays() -> Result<Vec<DisplayInfo>, String> {
    let monitors = screen_capture::monitors().map_err(|e| format!("列显示器失败：{e}"))?;
    Ok(monitors
        .iter()
        .enumerate()
        .map(|(index, monitor)| DisplayInfo {
            index: index as u32,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
            scale_factor: monitor.scale_factor,
            primary: monitor.primary,
        })
        .collect())
}

/// 取一帧。阻塞调用：截图与 `PrintWindow` 都是同步系统调用，调用方放进阻塞线程池。
#[cfg(feature = "focus-screen")]
pub fn capture(target: &FocusTarget) -> Result<image::RgbaImage, CaptureError> {
    match target {
        FocusTarget::Display { index } => {
            screen_capture::capture(*index as usize).map_err(display_capture_error)
        }
        FocusTarget::Window { hwnd } => capture_window(*hwnd),
    }
}

/// 显示器拔掉不会自己回来，算 `Gone` 停止盯梢；其它失败下一帧再试。
#[cfg(feature = "focus-screen")]
fn display_capture_error(error: ScreenCaptureError) -> CaptureError {
    match error {
        ScreenCaptureError::NoSuchMonitor { index, count } => {
            CaptureError::Gone(format!("没有第 {index} 块显示器（共 {count} 块）"))
        }
        ScreenCaptureError::Failed(reason) => {
            CaptureError::Failed(format!("截取显示器失败：{reason}"))
        }
    }
}

#[cfg(feature = "focus-screen")]
fn capture_window(hwnd: i64) -> Result<image::RgbaImage, CaptureError> {
    #[cfg(target_os = "windows")]
    {
        win32::capture_window(hwnd)
    }
    #[cfg(target_os = "macos")]
    {
        macos::capture_window(hwnd)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = hwnd;
        Err(CaptureError::Gone(
            "锁定应用窗口目前只支持 Windows 和 macOS".to_owned(),
        ))
    }
}

/// 进程路径 → 文件名。
#[cfg(feature = "focus-screen")]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn file_name(image_path: &str) -> &str {
    image_path.rsplit(['\\', '/']).next().unwrap_or(image_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets_round_trip_through_json_with_a_kind_tag() {
        let window = FocusTarget::Window { hwnd: 42 };
        let json = serde_json::to_value(&window).unwrap();
        assert_eq!(json, serde_json::json!({ "kind": "window", "hwnd": 42 }));
        let display: FocusTarget =
            serde_json::from_value(serde_json::json!({ "kind": "display", "index": 1 })).unwrap();
        assert_eq!(display, FocusTarget::Display { index: 1 });
    }

    #[cfg(feature = "focus-screen")]
    #[test]
    fn unplugged_monitors_stop_watching_but_other_failures_retry() {
        let gone = display_capture_error(ScreenCaptureError::NoSuchMonitor { index: 2, count: 1 });
        assert_eq!(
            gone,
            CaptureError::Gone("没有第 2 块显示器（共 1 块）".into())
        );
        let failed = display_capture_error(ScreenCaptureError::Failed("GetDIBits 失败".into()));
        assert_eq!(
            failed,
            CaptureError::Failed("截取显示器失败：GetDIBits 失败".into())
        );
    }

    #[cfg(feature = "focus-screen")]
    #[test]
    fn process_paths_shrink_to_their_file_name() {
        assert_eq!(
            file_name(r"C:\Program Files\WindowsApps\WindowsTerminal.exe"),
            "WindowsTerminal.exe"
        );
        assert_eq!(file_name("Feishu.exe"), "Feishu.exe");
    }

    /// 需要桌面会话：`cargo test --lib focus::capture -- --ignored --nocapture`
    #[cfg(feature = "focus-screen")]
    #[test]
    #[ignore]
    fn smoke_lists_and_captures_real_targets() {
        let windows = list_windows();
        for window in windows.iter().take(15) {
            eprintln!(
                "{:>10} {:<28} {}x{} min={} {}",
                window.hwnd,
                window.process_name,
                window.width,
                window.height,
                window.minimized,
                window.title
            );
        }
        let displays = list_displays().expect("displays");
        assert!(!displays.is_empty());
        let frame = capture(&FocusTarget::Display { index: 0 }).expect("display frame");
        eprintln!("display 0: {}x{}", frame.width(), frame.height());
        if let Some(window) = windows.iter().find(|w| !w.minimized) {
            let frame = capture(&FocusTarget::Window { hwnd: window.hwnd }).expect("window frame");
            let out = std::env::temp_dir().join("stabledge-focus-window-smoke.png");
            frame.save(&out).unwrap();
            eprintln!("window {} -> {}", window.title, out.display());
        }
    }
}
