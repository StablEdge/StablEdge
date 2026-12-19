//! 选择器怎么选目标：列出来挑，还是由系统弹框选（Linux 按取帧后端定，其它平台一律列出来挑）。

use serde::Serialize;

#[cfg(all(target_os = "linux", feature = "focus-screen"))]
use super::linux;

/// 选择器怎么选目标。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum FocusSelection {
    /// 应用自己列出屏幕和窗口，用户在列表里挑。
    List,
    /// 应用列不出来，用户点一下由系统弹框选（Wayland 的 xdg-desktop-portal）。
    SystemDialog,
}

/// 这台机器、这个会话上选目标的方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SelectionMode {
    /// 一类都盯不了时为空。
    pub selection: Option<FocusSelection>,
    /// 系统弹框方式下能选屏幕 / 窗口（列表方式按实测探测，这两项不用）。
    pub dialog_monitor: bool,
    pub dialog_window: bool,
    /// 截窗口截的是屏幕上那块区域：窗口被挡住时会截到挡在前面的内容。
    pub windows_include_overlap: bool,
    /// 一类都盯不了时的原因值。
    pub reason: Option<&'static str>,
}

/// 选目标的方式。阻塞（Linux 上可能要连 X 服务器、问会话总线），调用方放进阻塞线程池。
pub fn selection_mode() -> SelectionMode {
    #[cfg(all(target_os = "linux", feature = "focus-screen"))]
    {
        let caps = linux::capabilities();
        SelectionMode {
            selection: caps.selection.map(|selection| match selection {
                linux::Selection::List => FocusSelection::List,
                linux::Selection::SystemDialog => FocusSelection::SystemDialog,
            }),
            dialog_monitor: caps.sources.monitor,
            dialog_window: caps.sources.window,
            windows_include_overlap: caps.sources.window && !caps.window_offscreen,
            reason: caps.reason,
        }
    }
    // 纯终端宿主（没开 `focus-screen`）不走这里：屏幕、窗口专注在探测那层就报不支持。
    #[cfg(not(all(target_os = "linux", feature = "focus-screen")))]
    {
        SelectionMode {
            selection: Some(FocusSelection::List),
            dialog_monitor: false,
            dialog_window: false,
            windows_include_overlap: false,
            reason: None,
        }
    }
}
