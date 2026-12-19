//! macOS 实现：**截取用户浏览器窗口**。
//!
//! 与同目录的 [`super::macos`]（AppleScript 读页面文字）分工：那边问浏览器要内容，
//! 这边问窗口服务器要像素。两步各自的权限也不同——读文字要 Apple Events 授权，
//! 截图要「屏幕录制」权限。
//!
//! 两段式：
//!
//! 1. [`front_window_id`]：Core Graphics 的窗口列表里找浏览器最前面那扇窗口的 id；
//! 2. `screencapture -l <id>`：交给系统命令出图。
//!
//! 不自己调 `CGWindowListCreateImage`：它自 macOS 14 起被标记废弃（Apple 推
//! ScreenCaptureKit），而 `screencapture` 是系统一直维护的前端，按窗口 id 抓到的是
//! 窗口自身内容、不受其它窗口遮挡影响（与 Windows 侧
//! `PrintWindow(PW_RENDERFULLCONTENT)` 的语义对齐）。

use super::macos_firefox::{locate_any, Located};
use super::{macos::osascript, macos::window_title_script, BrowserWindow};
use crate::agent_browser::AgentBrowserError;
use core::ffi::c_void;
use objc2_core_foundation::{CFDictionary, CFString};
use objc2_core_graphics::CGWindowListOption;
use std::process::Command;

/// 出图失败时给出的引导。
///
/// `screencapture` 对「没有屏幕录制权限」和「窗口已最小化」报的是同一句
/// `could not create image from window`，分不开，所以两个原因都摆出来。
fn capture_failure_guidance(product: &str) -> AgentBrowserError {
    // 系统设置里列的是本应用的显示名（Me 档为 StablEdge Me，§98）。
    let app = crate::flavor::DISPLAY_NAME;
    AgentBrowserError::Internal(format!(
        "截取 {product} 窗口失败，通常是两个原因之一：一是 {app} 还没有「屏幕录制」\
权限——到「系统设置 → 隐私与安全性 → 屏幕录制」里勾选 {app} 并重启应用；二是该\
窗口已最小化——把它恢复出来再试。也可以改用 `text(target=\"user\")` 直接读页面文字，\
那条路不需要任何权限。"
    ))
}

/// 从 CFDictionary 里读一个整数字段。`macos_firefox` 读窗口名退路也用（§92）。
pub(super) fn dict_i64(dict: &CFDictionary, key: &CFString) -> Option<i64> {
    use objc2_core_foundation::{CFNumber, CFNumberType};

    let raw = unsafe { dict.value(key as *const CFString as *const c_void) };
    let number = unsafe { raw.cast::<CFNumber>().as_ref() }?;
    let mut out: i64 = 0;
    let ok = unsafe {
        number.value(
            CFNumberType::SInt64Type,
            (&mut out as *mut i64).cast::<c_void>(),
        )
    };
    ok.then_some(out)
}

/// 在一份窗口列表里找 `pid` 名下最靠前的普通窗口的 `CGWindowID`。
///
/// 列表按 Z 序从前到后，因此第一个命中的就是该进程最前面那扇。只认 `layer == 0`
/// （普通窗口层），把浮动面板、输入法候选窗、通知等排除掉。
fn window_id_in_list(pid: i32, options: CGWindowListOption) -> Option<u32> {
    use objc2_core_graphics::{
        kCGWindowLayer, kCGWindowNumber, kCGWindowOwnerPID, CGWindowListCopyWindowInfo,
    };

    let list = CGWindowListCopyWindowInfo(options, 0)?;
    for index in 0..list.count() {
        let raw = unsafe { list.value_at_index(index) };
        let Some(dict) = (unsafe { raw.cast::<CFDictionary>().as_ref() }) else {
            continue;
        };
        if dict_i64(dict, unsafe { kCGWindowOwnerPID }) != Some(i64::from(pid)) {
            continue;
        }
        if dict_i64(dict, unsafe { kCGWindowLayer }) != Some(0) {
            continue;
        }
        if let Some(number) = dict_i64(dict, unsafe { kCGWindowNumber }) {
            return u32::try_from(number).ok();
        }
    }
    None
}

/// 找浏览器最前面那扇窗口的 `CGWindowID`。
///
/// 两轮：先只看在屏窗口（用户眼前那扇，也是最可能截出有效内容的），没有再放宽到全量。
/// 放宽这一步是必需的——`OptionOnScreenOnly` 会把**其它 Space 与已最小化**的窗口一并
/// 排除，而「用户全屏用着别的 app，浏览器在另一个 Space」恰恰是最常见的情形，本机实测
/// 此时在屏列表里一扇 Safari 窗口都没有。
fn front_window_id(pid: i32) -> Option<u32> {
    window_id_in_list(
        pid,
        CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements,
    )
    .or_else(|| {
        window_id_in_list(
            pid,
            CGWindowListOption::OptionAll | CGWindowListOption::ExcludeDesktopElements,
        )
    })
}

/// `screencapture` 的报错是否是权限问题。
pub fn is_permission_error(stderr: &str) -> bool {
    let lowered = stderr.to_ascii_lowercase();
    lowered.contains("could not create image")
        || lowered.contains("not permitted")
        || lowered.contains("cannot run")
}

/// 截取用户浏览器当前窗口为 PNG。
pub fn capture_png() -> Result<(BrowserWindow, Vec<u8>), AgentBrowserError> {
    // Firefox 没有 AppleScript 字典，标题改由辅助功能 / 窗口列表读（§92）。
    let located = locate_any()?;
    let (product, pid) = match &located {
        Located::Script(dialect, pid) => (dialect.product, *pid),
        Located::Firefox(firefox) => (firefox.product, firefox.pid),
    };
    let window_id = front_window_id(pid)
        .ok_or_else(|| AgentBrowserError::NoTarget(format!("{product} 没有可见窗口可供截图。")))?;
    let title = match &located {
        Located::Script(dialect, _) => osascript(&window_title_script(dialect)).unwrap_or_default(),
        Located::Firefox(firefox) => super::macos_firefox::window_title(firefox),
    };

    // screencapture 只写文件、不走 stdout；用完即删。
    let path =
        std::env::temp_dir().join(format!("stabledge-user-shot-{}.png", uuid::Uuid::new_v4()));
    let output = Command::new("/usr/sbin/screencapture")
        .args(["-x", "-o", "-l", &window_id.to_string()])
        .arg(&path)
        .output()
        .map_err(|e| AgentBrowserError::Internal(format!("screencapture spawn failed: {e}")))?;
    let bytes = std::fs::read(&path);
    let _ = std::fs::remove_file(&path);

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let bytes = match bytes {
        Ok(bytes) if !bytes.is_empty() => bytes,
        _ => {
            tracing::warn!(
                target: "stabledge::agent_browser",
                browser = product,
                window_id,
                stderr = %stderr,
                "screencapture produced no image"
            );
            if is_permission_error(&stderr) || stderr.is_empty() {
                return Err(capture_failure_guidance(product));
            }
            return Err(AgentBrowserError::Internal(format!(
                "截取 {product} 窗口失败：{stderr}"
            )));
        }
    };

    Ok((
        BrowserWindow {
            hwnd: pid as isize,
            browser: product,
            title: super::strip_title_suffix(title.trim(), product),
        },
        bytes,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 权限缺失时 `screencapture` 只在 stderr 留一行英文，认不出来就会把它透给 agent。
    #[test]
    fn detects_screen_recording_denial() {
        assert!(is_permission_error(
            "screencapture: cannot run at login window."
        ));
        assert!(is_permission_error("could not create image from window id"));
        assert!(!is_permission_error("invalid window id"));
    }

    /// 只锁「取值链路通」：CFDictionary → CFNumber 走的是裸指针，写错会静默返回
    /// `None` 而不是编译失败，所以要拿真实窗口列表验一遍。
    #[test]
    fn reads_window_numbers_from_core_graphics() {
        use objc2_core_graphics::{kCGWindowNumber, kCGWindowOwnerPID, CGWindowListCopyWindowInfo};

        let list = CGWindowListCopyWindowInfo(
            CGWindowListOption::OptionAll | CGWindowListOption::ExcludeDesktopElements,
            0,
        )
        .expect("窗口列表不该为空");
        assert!(list.count() > 0);

        let mut decoded = 0usize;
        for index in 0..list.count() {
            let raw = unsafe { list.value_at_index(index) };
            let Some(dict) = (unsafe { raw.cast::<CFDictionary>().as_ref() }) else {
                continue;
            };
            if dict_i64(dict, unsafe { kCGWindowOwnerPID }).is_some()
                && dict_i64(dict, unsafe { kCGWindowNumber }).is_some()
            {
                decoded += 1;
            }
        }
        assert!(
            decoded > 0,
            "一个窗口的 pid/number 都读不出来，取值链路有问题"
        );
    }

    /// 只查在屏窗口会漏掉「浏览器在另一个 Space」这个最常见情形（本机实测：在屏列表里
    /// 一扇 Safari 窗口都没有），因此必须有全量兜底。
    #[test]
    fn falls_back_beyond_onscreen_windows() {
        let onscreen =
            CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
        let all = CGWindowListOption::OptionAll | CGWindowListOption::ExcludeDesktopElements;

        // 不存在的 pid：两轮都查不到，得到 None 而不是 panic。
        assert!(window_id_in_list(-1, onscreen).is_none());
        assert!(window_id_in_list(-1, all).is_none());
        assert!(front_window_id(-1).is_none());
    }

    /// 手动实测用：需要浏览器开着窗口，且宿主进程已获屏幕录制权限。
    /// `cargo test --lib -- --ignored --nocapture capture_probe`
    #[test]
    #[ignore = "需要本机有可见浏览器窗口与屏幕录制权限"]
    fn capture_probe() {
        match capture_png() {
            Ok((window, bytes)) => {
                println!(
                    "captured {} bytes from {} / {:?}",
                    bytes.len(),
                    window.browser,
                    window.title
                );
                assert_eq!(&bytes[1..4], b"PNG");
            }
            Err(e) => println!("capture failed: {e}"),
        }
    }
}
