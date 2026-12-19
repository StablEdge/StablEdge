//! 显示器枚举与整屏取帧，`take_screenshot`（`security::server::routes::screenshot`）与专注
//! 模式锁定显示器（`focus::capture`）共用同一套序号。
//!
//! Windows 走自家 GDI 实现（[`win32`]），不再用第三方 `screenshots` crate：它在 Windows 上
//! 自带 windows 0.51 与 display-info（windows 0.52）两棵未审计的依赖树；每取一帧都在库内
//! 重新枚举显示器、为每块屏建设备 DC、再按设备名哈希回查，像素整帧复制四次（4K 屏约
//! 90ms/帧，专注模式按帧循环调用）；Per-Monitor-V2 下它的 `scale_factor` 恒为 1。
//! macOS 仍用 `screenshots`（CoreGraphics），行为不变。
//! Linux 走专注模式的 X11 后端（`focus::capture::linux`），两处序号一致；Wayland 下应用不能
//! 自己截屏（只能由用户在系统弹框里选），这里列不出显示器。那个后端要链 xcb，只在 `focus-screen` 下编；
//! Linux 纯终端宿主走最后的空实现（列不出显示器，取帧报不支持）。
//!
//! 两种宿主都编（不再跟 `focus-screen` 走）：能不能截看 `host::capabilities::current()`，没有屏幕时
//! `take_screenshot` 回 `SCREEN_NO_DISPLAY`，且不调本模块（纯终端宿主的 user32 / gdi32 是延迟加载的）。

use std::fmt;

#[cfg(target_os = "windows")]
pub(crate) mod win32;

/// 一块显示器。坐标与尺寸是虚拟桌面上的物理像素（宿主进程为 Per-Monitor-V2 感知）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Monitor {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f32,
    pub primary: bool,
}

/// 取帧失败的原因。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScreenCaptureError {
    /// 序号越界：显示器被拔掉，或序号本就不存在。
    NoSuchMonitor { index: usize, count: usize },
    /// 系统调用失败。
    Failed(String),
}

impl fmt::Display for ScreenCaptureError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NoSuchMonitor { index, count } => {
                write!(f, "monitor {index} not found ({count} available)")
            }
            Self::Failed(reason) => f.write_str(reason),
        }
    }
}

/// 按系统枚举顺序列出显示器；下标就是 [`capture`] 的 `index`。
pub fn monitors() -> Result<Vec<Monitor>, ScreenCaptureError> {
    platform::monitors()
}

/// 截取第 `index` 块显示器的整屏画面。阻塞调用，调用方放进阻塞线程池。
pub fn capture(index: usize) -> Result<image::RgbaImage, ScreenCaptureError> {
    platform::capture(index)
}

#[cfg_attr(
    not(any(
        target_os = "windows",
        target_os = "macos",
        all(target_os = "linux", feature = "focus-screen")
    )),
    allow(dead_code)
)]
fn pick<T: Copy>(list: &[T], index: usize) -> Result<T, ScreenCaptureError> {
    list.get(index)
        .copied()
        .ok_or(ScreenCaptureError::NoSuchMonitor {
            index,
            count: list.len(),
        })
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{pick, win32, Monitor, ScreenCaptureError};

    pub(super) fn monitors() -> Result<Vec<Monitor>, ScreenCaptureError> {
        win32::monitors().map_err(ScreenCaptureError::Failed)
    }

    pub(super) fn capture(index: usize) -> Result<image::RgbaImage, ScreenCaptureError> {
        let monitor = pick(&monitors()?, index)?;
        win32::capture_monitor(&monitor).map_err(ScreenCaptureError::Failed)
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{pick, Monitor, ScreenCaptureError};

    fn screens() -> Result<Vec<screenshots::Screen>, ScreenCaptureError> {
        screenshots::Screen::all()
            .map_err(|e| ScreenCaptureError::Failed(format!("list monitors failed: {e}")))
    }

    pub(super) fn monitors() -> Result<Vec<Monitor>, ScreenCaptureError> {
        Ok(screens()?
            .iter()
            .map(|screen| {
                let info = screen.display_info;
                Monitor {
                    x: info.x,
                    y: info.y,
                    width: info.width,
                    height: info.height,
                    scale_factor: info.scale_factor,
                    primary: info.is_primary,
                }
            })
            .collect())
    }

    pub(super) fn capture(index: usize) -> Result<image::RgbaImage, ScreenCaptureError> {
        pick(&screens()?, index)?
            .capture()
            .map_err(|e| ScreenCaptureError::Failed(e.to_string()))
    }
}

#[cfg(all(target_os = "linux", feature = "focus-screen"))]
mod platform {
    use super::{pick, Monitor, ScreenCaptureError};
    use crate::focus::capture::linux;

    pub(super) fn monitors() -> Result<Vec<Monitor>, ScreenCaptureError> {
        Ok(linux::list_displays()
            .map_err(ScreenCaptureError::Failed)?
            .into_iter()
            .map(|display| Monitor {
                x: display.x,
                y: display.y,
                width: display.width,
                height: display.height,
                scale_factor: display.scale_factor,
                primary: display.primary,
            })
            .collect())
    }

    pub(super) fn capture(index: usize) -> Result<image::RgbaImage, ScreenCaptureError> {
        pick(&monitors()?, index)?;
        linux::capture_display(index as u32)
            .map_err(|error| ScreenCaptureError::Failed(error.to_string()))
    }
}

#[cfg(not(any(
    target_os = "windows",
    target_os = "macos",
    all(target_os = "linux", feature = "focus-screen")
)))]
mod platform {
    use super::{Monitor, ScreenCaptureError};

    const UNSUPPORTED: &str = "screen capture is not available in this build";

    pub(super) fn monitors() -> Result<Vec<Monitor>, ScreenCaptureError> {
        Ok(Vec::new())
    }

    pub(super) fn capture(_index: usize) -> Result<image::RgbaImage, ScreenCaptureError> {
        Err(ScreenCaptureError::Failed(UNSUPPORTED.to_owned()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pick_returns_the_indexed_item() {
        assert_eq!(pick(&[10, 20, 30], 1), Ok(20));
    }

    #[test]
    fn pick_reports_index_and_count_when_out_of_range() {
        let err = pick(&[10, 20], 2).unwrap_err();
        assert_eq!(
            err,
            ScreenCaptureError::NoSuchMonitor { index: 2, count: 2 }
        );
        assert_eq!(err.to_string(), "monitor 2 not found (2 available)");
    }

    #[test]
    fn failed_displays_its_reason_verbatim() {
        assert_eq!(
            ScreenCaptureError::Failed("boom".into()).to_string(),
            "boom"
        );
    }
}
