//! 取帧：屏幕录制授权、枚举显示器、每块屏冻结一帧（CoreGraphics），转成 sRGB 的 BGRA。
//!
//! 屏幕录制授权按负责进程（本应用）判定：没授权时系统截出来只有桌面背景，所以先查授权，
//! 没授权就请求 / 打开系统设置，并以 `SCREENSHOT_CAPTURE_FAILED` 结束本次。
//!
//! 坐标约定：`Display::bounds` 是 CG 全局坐标（主屏左上为原点，单位点）；`Monitor` 的宽高是
//! 冻结帧的物理像素（引擎、结果校验都按像素算），`x / y` 是点坐标原点，`scale_factor` = 像素 / 点。

use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

use objc2_core_foundation::{CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    kCGColorSpaceSRGB, CGBitmapContextCreate, CGColorSpace, CGContext, CGDirectDisplayID,
    CGDisplayBounds, CGDisplayCopyDisplayMode, CGDisplayMode, CGGetActiveDisplayList, CGImage,
    CGMainDisplayID,
};

use crate::screen_capture::Monitor;

/// 系统设置「隐私与安全性 › 屏幕与系统录音」。
const SCREEN_CAPTURE_SETTINGS: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
/// 最多认这么多块屏。
const MAX_DISPLAYS: u32 = 16;
pub(super) const BYTES_PER_PIXEL: usize = 4;
const BITS_PER_COMPONENT: usize = 8;
/// BGRA 内存序：32 位小端 + alpha 在前（预乘；冻结帧不透明，预乘不改值）。
pub(super) const BGRA_BITMAP_INFO: u32 = (2 << 12) | 2;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// 本进程是否已经请求过一次屏幕录制授权：第一次让系统弹框（框里有「打开系统设置」），
/// 之后系统不再弹，改为直接打开设置页。
static REQUESTED: AtomicBool = AtomicBool::new(false);

/// 屏幕录制是否已授权。`CGPreflightScreenCaptureAccess` 按进程缓存，本进程启动后才授予的
/// 要起一个新进程再查一次（同 `system_privacy` 的探测子进程）。
pub(super) fn screen_capture_granted() -> bool {
    // SAFETY: 无参数的只读 TCC 查询。
    if unsafe { CGPreflightScreenCaptureAccess() } {
        return true;
    }
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    Command::new(exe)
        .arg(crate::commands::system_privacy::SCREEN_CAPTURE_PROBE_ARG)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// 没授权时引导用户去授权（见 [`REQUESTED`]）。
pub(super) fn ask_for_screen_capture() {
    if !REQUESTED.swap(true, Ordering::Relaxed) {
        // SAFETY: 无参数；TCC 里还没有本应用记录时弹系统框，否则静默返回。
        unsafe { CGRequestScreenCaptureAccess() };
        return;
    }
    if let Err(error) = crate::security::system_open::open_settings_link(SCREEN_CAPTURE_SETTINGS) {
        tracing::warn!(%error, "screen recording settings not opened");
    }
}

/// 一块屏在开始那一刻的布局：看门时比它，变了（插拔、改分辨率、换主屏）就取消。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Layout {
    pub(super) id: CGDirectDisplayID,
    /// CG 全局坐标（点）。
    pub(super) bounds: CGRect,
    /// 当前显示模式的后备像素宽高。
    pub(super) pixels: (usize, usize),
    pub(super) main: bool,
}

/// 当前所有活动显示器，主屏在前（Cocoa 坐标以主屏为基准，焦点缺省也落主屏）。
pub(super) fn layout() -> Result<Vec<Layout>, String> {
    let mut ids = [0 as CGDirectDisplayID; MAX_DISPLAYS as usize];
    let mut count = 0u32;
    // SAFETY: 缓冲区长度就是 MAX_DISPLAYS；count 是本地变量。
    let error = unsafe { CGGetActiveDisplayList(MAX_DISPLAYS, ids.as_mut_ptr(), &mut count) };
    if error.0 != 0 {
        return Err(format!("display list unavailable ({})", error.0));
    }
    let main = CGMainDisplayID();
    let mut displays: Vec<Layout> = ids
        .iter()
        .take(count as usize)
        .map(|&id| {
            let mode = CGDisplayCopyDisplayMode(id);
            Layout {
                id,
                bounds: CGDisplayBounds(id),
                pixels: (
                    CGDisplayMode::pixel_width(mode.as_deref()),
                    CGDisplayMode::pixel_height(mode.as_deref()),
                ),
                main: id == main,
            }
        })
        .collect();
    displays.sort_by_key(|display| !display.main);
    if displays.is_empty() {
        return Err("no monitor to capture".to_owned());
    }
    Ok(displays)
}

/// 一块屏的冻结帧。
pub(super) struct Grabbed {
    pub(super) layout: Layout,
    pub(super) monitor: Monitor,
    /// sRGB、不透明 BGRA，行紧排（`monitor.width * 4` 一行）。
    pub(super) bgra: Vec<u8>,
}

/// 每块屏取一帧（阻塞，放进阻塞线程池调用）。
pub(super) fn grab_all() -> Result<Vec<Grabbed>, String> {
    let displays = layout()?;
    let mut grabbed = Vec::with_capacity(displays.len());
    for display in displays {
        // 取帧 API 自 macOS 14 标为废弃（推 ScreenCaptureKit），但各版本仍可用；最低支持 12，
        // 而 ScreenCaptureKit 的单帧截图要 14 起才有。
        #[allow(deprecated)]
        let image = objc2_core_graphics::CGDisplayCreateImage(display.id)
            .ok_or("display image unavailable")?;
        let width = CGImage::width(Some(&image));
        let height = CGImage::height(Some(&image));
        let bgra = to_srgb_bgra(&image, width, height)?;
        grabbed.push(Grabbed {
            layout: display,
            monitor: monitor_of(&display, width, height)?,
            bgra,
        });
    }
    Ok(grabbed)
}

/// 布局 + 帧的像素尺寸 → 引擎用的显示器描述。
pub(super) fn monitor_of(display: &Layout, width: usize, height: usize) -> Result<Monitor, String> {
    let points = display.bounds.size.width;
    if points <= 0.0 || width == 0 || height == 0 {
        return Err("display has no size".to_owned());
    }
    Ok(Monitor {
        x: display.bounds.origin.x.round() as i32,
        y: display.bounds.origin.y.round() as i32,
        width: u32::try_from(width).map_err(|_| "display too wide")?,
        height: u32::try_from(height).map_err(|_| "display too tall")?,
        scale_factor: (width as f64 / points) as f32,
        primary: display.main,
    })
}

/// 把帧画进 sRGB 的 BGRA 位图（显示器色彩配置 → sRGB 只转这一次；之后预览、导出、取色都按 sRGB）。
fn to_srgb_bgra(image: &CGImage, width: usize, height: usize) -> Result<Vec<u8>, String> {
    let stride = width
        .checked_mul(BYTES_PER_PIXEL)
        .ok_or("display too wide")?;
    let mut bgra = vec![0u8; stride.checked_mul(height).ok_or("display too tall")?];
    let context = bitmap_context(&mut bgra, width, height)?;
    let rect = CGRect::new(
        CGPoint::new(0.0, 0.0),
        CGSize::new(width as f64, height as f64),
    );
    CGContext::draw_image(Some(&context), rect, Some(image));
    drop(context);
    Ok(bgra)
}

/// 以 `pixels` 为后备内存的 sRGB BGRA 位图上下文。调用方要在 `pixels` 失效前丢掉返回值。
pub(super) fn bitmap_context(
    pixels: &mut [u8],
    width: usize,
    height: usize,
) -> Result<CFRetained<CGContext>, String> {
    let stride = width * BYTES_PER_PIXEL;
    if pixels.len() < stride * height {
        return Err("bitmap buffer too small".to_owned());
    }
    let space = srgb()?;
    // SAFETY: `pixels` 至少 stride × height 字节，且比上下文活得久（调用方保证）。
    unsafe {
        CGBitmapContextCreate(
            pixels.as_mut_ptr().cast(),
            width,
            height,
            BITS_PER_COMPONENT,
            stride,
            Some(&space),
            BGRA_BITMAP_INFO,
        )
    }
    .ok_or_else(|| "bitmap context not created".to_owned())
}

pub(super) fn srgb() -> Result<CFRetained<CGColorSpace>, String> {
    // SAFETY: 系统导出的常量名字符串，进程存活期间有效。
    CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }))
        .ok_or_else(|| "sRGB colour space unavailable".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn display(points: f64) -> Layout {
        Layout {
            id: 1,
            bounds: CGRect::new(CGPoint::new(-1440.0, 0.0), CGSize::new(points, 900.0)),
            pixels: (2880, 1800),
            main: false,
        }
    }

    #[test]
    fn monitors_are_measured_in_frame_pixels() {
        let monitor = monitor_of(&display(1440.0), 2880, 1800).unwrap();
        assert_eq!((monitor.x, monitor.y), (-1440, 0));
        assert_eq!((monitor.width, monitor.height), (2880, 1800));
        assert!((monitor.scale_factor - 2.0).abs() < f32::EPSILON);
        assert!(monitor_of(&display(0.0), 2880, 1800).is_err());
    }

    #[test]
    fn bitmaps_are_bgra_in_memory() {
        let mut pixels = vec![0u8; 4];
        let context = bitmap_context(&mut pixels, 1, 1).unwrap();
        let red = objc2_core_graphics::CGColor::new_srgb(1.0, 0.0, 0.0, 1.0);
        CGContext::set_fill_color_with_color(Some(&context), Some(&red));
        CGContext::fill_rect(
            Some(&context),
            CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(1.0, 1.0)),
        );
        drop(context);
        assert_eq!(pixels, vec![0, 0, 255, 255]);
    }

    #[test]
    fn there_is_at_least_one_display() {
        let displays = layout().unwrap();
        assert!(displays[0].main);
    }
}
