//! macOS 实现：Core Graphics 窗口列表列顶层窗，`screencapture -l <id>` 取单窗画面。
//!
//! 与 `agent_browser/system_browser/macos_capture.rs` 同一做法：不调已废弃的
//! `CGWindowListCreateImage`；`screencapture` 按窗口 id 抓的是窗口自身内容，被遮挡
//! 不影响（对齐 Windows 侧 `PrintWindow`）。每帧起一个新进程，屏幕录制授权按进程缓存，
//! 这样用户在系统提示里选「稍后」后不用重启 StablEdge 也能取到画面。
//!
//! 不在屏的窗口分三种（保护清单 §43）：在别的 Space（含别的全屏应用）——`screencapture -l`
//! 照样取得到画面，按普通窗口列出；最小化、所属应用被 cmd+H 隐藏——取不到画面，标
//! `minimized`。区分靠 SkyLight 私有的 `SLSCopySpacesForWindows`（运行时 dlsym，取不到就
//! 当作可取画面，交给取帧时再判）。

use super::{CaptureError, WindowInfo};
use core::ffi::c_void;
use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication};
use objc2_core_foundation::{CFDictionary, CFNumber, CFNumberType, CFString};
use objc2_core_graphics::{
    kCGWindowAlpha, kCGWindowBounds, kCGWindowIsOnscreen, kCGWindowLayer, kCGWindowName,
    kCGWindowNumber, kCGWindowOwnerName, kCGWindowOwnerPID, CGWindowListCopyWindowInfo,
    CGWindowListOption,
};
use std::collections::HashSet;
use std::process::Command;

/// 比这还小的普通层窗口是应用的隐形辅助窗（状态栏项、拖放代理等），用户不会去锁定。
const MIN_SIDE: i64 = 80;

fn value<'a>(dict: &'a CFDictionary, key: &CFString) -> Option<&'a c_void> {
    let raw = unsafe { dict.value(key as *const CFString as *const c_void) };
    unsafe { raw.as_ref() }
}

fn number(dict: &CFDictionary, key: &CFString, kind: CFNumberType) -> Option<f64> {
    let number = unsafe {
        (value(dict, key)? as *const c_void)
            .cast::<CFNumber>()
            .as_ref()
    }?;
    if kind == CFNumberType::Float64Type {
        let mut out = 0f64;
        let ok = unsafe { number.value(kind, (&mut out as *mut f64).cast()) };
        return ok.then_some(out);
    }
    let mut out = 0i64;
    let ok = unsafe { number.value(CFNumberType::SInt64Type, (&mut out as *mut i64).cast()) };
    ok.then_some(out as f64)
}

fn int(dict: &CFDictionary, key: &CFString) -> Option<i64> {
    number(dict, key, CFNumberType::SInt64Type).map(|v| v as i64)
}

fn text(dict: &CFDictionary, key: &CFString) -> String {
    value(dict, key)
        .and_then(|raw| unsafe { (raw as *const c_void).cast::<CFString>().as_ref() })
        .map(|s| s.to_string())
        .unwrap_or_default()
}

/// `kCGWindowIsOnscreen` 是 CFBoolean；缺省（不在屏）时字典里没有这个键。
fn onscreen(dict: &CFDictionary) -> bool {
    value(dict, unsafe { kCGWindowIsOnscreen }).is_some_and(|raw| {
        let b = unsafe {
            (raw as *const c_void)
                .cast::<objc2_core_foundation::CFBoolean>()
                .as_ref()
        };
        b.is_some_and(|b| b.as_bool())
    })
}

fn size(dict: &CFDictionary) -> Option<(i64, i64)> {
    let bounds = unsafe {
        (value(dict, kCGWindowBounds)? as *const c_void)
            .cast::<CFDictionary>()
            .as_ref()
    }?;
    let w = int(bounds, &CFString::from_static_str("Width"))?;
    let h = int(bounds, &CFString::from_static_str("Height"))?;
    Some((w, h))
}

/// 窗口所在的 Space（SkyLight 私有接口，运行时取符号；取不到返回 `None`）。
mod spaces {
    use core::ffi::c_void;
    use std::sync::OnceLock;

    #[repr(C)]
    struct CFArrayCallBacks {
        version: isize,
        retain: *const c_void,
        release: *const c_void,
        copy_description: *const c_void,
        equal: *const c_void,
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFTypeArrayCallBacks: CFArrayCallBacks;
        fn CFArrayCreate(
            alloc: *const c_void,
            values: *const *const c_void,
            count: isize,
            callbacks: *const CFArrayCallBacks,
        ) -> *const c_void;
        fn CFNumberCreate(alloc: *const c_void, kind: isize, value: *const c_void)
            -> *const c_void;
        fn CFNumberGetValue(number: *const c_void, kind: isize, out: *mut c_void) -> bool;
        fn CFArrayGetCount(array: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(array: *const c_void, index: isize) -> *const c_void;
        fn CFRelease(object: *const c_void);
    }

    const K_CF_NUMBER_SINT32: isize = 3;
    const K_CF_NUMBER_SINT64: isize = 4;
    /// kCGSAllSpacesMask：当前、其它与用户 Space 全部。
    const ALL_SPACES_MASK: i32 = 7;

    type MainConnection = unsafe extern "C" fn() -> i32;
    type CopySpacesForWindows = unsafe extern "C" fn(i32, i32, *const c_void) -> *const c_void;

    struct SkyLight {
        connection: i32,
        copy_spaces: CopySpacesForWindows,
    }

    fn skylight() -> Option<&'static SkyLight> {
        static CELL: OnceLock<Option<SkyLight>> = OnceLock::new();
        CELL.get_or_init(|| unsafe {
            let path = c"/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight";
            let handle = libc::dlopen(path.as_ptr(), libc::RTLD_LAZY);
            if handle.is_null() {
                return None;
            }
            let main = libc::dlsym(handle, c"SLSMainConnectionID".as_ptr());
            let copy = libc::dlsym(handle, c"SLSCopySpacesForWindows".as_ptr());
            if main.is_null() || copy.is_null() {
                return None;
            }
            let main: MainConnection = std::mem::transmute(main);
            Some(SkyLight {
                connection: main(),
                copy_spaces: std::mem::transmute::<*mut c_void, CopySpacesForWindows>(copy),
            })
        })
        .as_ref()
    }

    /// 窗口所在 Space 的 id 列表；最小化的窗口通常为空。
    pub(super) fn of(window: u32) -> Option<Vec<u64>> {
        let sky = skylight()?;
        unsafe {
            let id = window as i32;
            let number = CFNumberCreate(
                std::ptr::null(),
                K_CF_NUMBER_SINT32,
                (&id as *const i32).cast(),
            );
            if number.is_null() {
                return None;
            }
            let values = [number];
            let array = CFArrayCreate(std::ptr::null(), values.as_ptr(), 1, &kCFTypeArrayCallBacks);
            CFRelease(number);
            if array.is_null() {
                return None;
            }
            let result = (sky.copy_spaces)(sky.connection, ALL_SPACES_MASK, array);
            CFRelease(array);
            if result.is_null() {
                return None;
            }
            let mut out = Vec::new();
            for index in 0..CFArrayGetCount(result) {
                let item = CFArrayGetValueAtIndex(result, index);
                let mut space = 0i64;
                if !item.is_null()
                    && CFNumberGetValue(item, K_CF_NUMBER_SINT64, (&mut space as *mut i64).cast())
                {
                    out.push(space as u64);
                }
            }
            CFRelease(result);
            Some(out)
        }
    }

    pub(super) fn available() -> bool {
        skylight().is_some()
    }
}

/// 不在屏的窗口为什么不在屏。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Offscreen {
    /// 在别的 Space（或别的全屏应用里）：取得到画面。
    OtherSpace,
    /// 最小化 / 应用被隐藏：取不到画面。
    Unavailable,
}

/// 判定规则（纯函数，便于单测）：应用被隐藏 → 取不到；不知道 Space（私有接口不可用）→
/// 交给取帧时再判；没有 Space（最小化）→ 取不到；所在 Space 正显示在某块屏上却不在屏 →
/// 最小化；否则在别的 Space。
fn offscreen_kind(
    app_hidden: bool,
    window_spaces: Option<&[u64]>,
    visible_spaces: &HashSet<u64>,
) -> Offscreen {
    if app_hidden {
        return Offscreen::Unavailable;
    }
    match window_spaces {
        None => Offscreen::OtherSpace,
        Some([]) => Offscreen::Unavailable,
        Some(spaces) if spaces.iter().any(|s| visible_spaces.contains(s)) => Offscreen::Unavailable,
        Some(_) => Offscreen::OtherSpace,
    }
}

/// 这条窗口记录是不是用户会去切换的应用窗（`minimized` 先按「是否在屏」填，列表阶段再细分）。
fn classify(dict: &CFDictionary, own_pid: u32) -> Option<WindowInfo> {
    // 只认普通窗口层：菜单栏、程序坞、浮动面板、输入法候选窗都在别的层。
    if int(dict, unsafe { kCGWindowLayer })? != 0 {
        return None;
    }
    let pid = u32::try_from(int(dict, unsafe { kCGWindowOwnerPID })?).ok()?;
    if pid == own_pid {
        return None;
    }
    if number(dict, unsafe { kCGWindowAlpha }, CFNumberType::Float64Type).is_some_and(|a| a <= 0.0)
    {
        return None;
    }
    let (width, height) = size(dict)?;
    if width < MIN_SIDE || height < MIN_SIDE {
        return None;
    }
    let process_name = text(dict, unsafe { kCGWindowOwnerName });
    let name = text(dict, unsafe { kCGWindowName });
    let visible = onscreen(dict);
    // 不在屏的无标题记录几乎全是应用的占位窗（500×500 的隐形窗、标签栏条等）；真正被
    // 最小化或在别的 Space 的窗口都带标题。标题要屏幕录制授权才读得到，所以在屏窗口
    // 没标题时用应用名兜底，列表照样能选。
    if name.trim().is_empty() && !visible {
        return None;
    }
    let title = if name.trim().is_empty() {
        process_name.clone()
    } else {
        name
    };
    if title.trim().is_empty() {
        return None;
    }
    Some(WindowInfo {
        hwnd: int(dict, unsafe { kCGWindowNumber })?,
        title,
        process_name,
        pid,
        width: width as i32,
        height: height as i32,
        // 不在屏 = 最小化、被 cmd+H 隐藏或在另一个 Space；list_windows 再细分（别的 Space
        // 取得到画面，不算 minimized）。
        minimized: !visible,
    })
}

/// 对窗口服务器的每条窗口记录跑一遍 `pick`，收集命中的结果（Z 序，最上面的在前）。
fn scan_windows<R>(mut pick: impl FnMut(&CFDictionary) -> Option<R>) -> Vec<R> {
    let Some(list) = CGWindowListCopyWindowInfo(
        CGWindowListOption::OptionAll | CGWindowListOption::ExcludeDesktopElements,
        0,
    ) else {
        return Vec::new();
    };
    (0..list.count())
        .filter_map(|index| {
            let raw = unsafe { list.value_at_index(index) };
            pick(unsafe { raw.cast::<CFDictionary>().as_ref() }?)
        })
        .collect()
}

pub(super) fn list_windows(own_pid: u32) -> Vec<WindowInfo> {
    let windows = scan_windows(|dict| classify(dict, own_pid));
    let space_lookup = spaces::available();
    // 正显示在屏上的 Space：在屏普通层窗口所在的 Space（含 StablEdge 自己的窗口——它全屏时
    // 当前 Space 只有它；只属于一个 Space 的才算，跨所有 Space 的浮层不代表当前显示的是哪个）。
    let visible_spaces: HashSet<u64> = if space_lookup {
        scan_windows(|dict| {
            if int(dict, unsafe { kCGWindowLayer })? != 0 || !onscreen(dict) {
                return None;
            }
            int(dict, unsafe { kCGWindowNumber })
        })
        .into_iter()
        .filter_map(|id| spaces::of(id as u32))
        .filter(|s| s.len() == 1)
        .flatten()
        .collect()
    } else {
        HashSet::new()
    };
    windows
        .into_iter()
        .filter_map(|mut window| {
            if !window.minimized {
                return Some(window);
            }
            let app = NSRunningApplication::runningApplicationWithProcessIdentifier(
                window.pid as libc::pid_t,
            );
            // 不在屏又不是普通应用（状态栏工具、系统服务的弹窗、电脑控制的光晕窗等）的窗口
            // 用户不会去锁定；在屏的照样列（有些状态栏工具开着设置窗）。
            if app
                .as_ref()
                .is_some_and(|a| a.activationPolicy() != NSApplicationActivationPolicy::Regular)
            {
                return None;
            }
            let hidden = app.as_ref().is_some_and(|a| a.isHidden());
            let window_spaces = if space_lookup {
                spaces::of(window.hwnd as u32)
            } else {
                None
            };
            window.minimized = offscreen_kind(hidden, window_spaces.as_deref(), &visible_spaces)
                == Offscreen::Unavailable;
            Some(window)
        })
        .collect()
}

pub(super) fn capture_window(raw_id: i64) -> Result<image::RgbaImage, CaptureError> {
    let id =
        u32::try_from(raw_id).map_err(|_| CaptureError::Gone("这扇窗口已经关闭了".to_owned()))?;
    let found = scan_windows(|dict| {
        (int(dict, unsafe { kCGWindowNumber }) == Some(i64::from(id))).then(|| onscreen(dict))
    });
    let Some(&visible) = found.first() else {
        return Err(CaptureError::Gone("这扇窗口已经关闭了".to_owned()));
    };
    let path = std::env::temp_dir().join(format!("stabledge-focus-{}.png", uuid::Uuid::new_v4()));
    // -x 静音，-o 不带窗口阴影，-l 按窗口 id。
    let output = Command::new("/usr/sbin/screencapture")
        .args(["-x", "-o", "-t", "png", "-l", &id.to_string()])
        .arg(&path)
        .output()
        .map_err(|e| CaptureError::Failed(format!("启动 screencapture 失败：{e}")))?;
    let bytes = std::fs::read(&path);
    let _ = std::fs::remove_file(&path);
    let bytes = match bytes {
        Ok(bytes) if !bytes.is_empty() => bytes,
        // 最小化 / cmd+H 隐藏的窗口没有可抓的内容；在别的 Space 的窗口有时还抓得到，所以先试再判。
        _ if !visible => return Err(CaptureError::Hidden),
        _ => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(CaptureError::Failed(format!(
                "截取窗口失败：请到「系统设置 → 隐私与安全性 → 屏幕录制」允许 StablEdge（{}）",
                stderr.trim()
            )));
        }
    };
    image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)
        .map(|frame| frame.to_rgba8())
        .map_err(|e| CaptureError::Failed(format!("解码窗口截图失败：{e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 字段走的是裸指针取值，写错只会静默返回 `None`；拿真实窗口列表验一遍取值链路。
    #[test]
    fn reads_real_window_records_and_skips_its_own_process() {
        let decoded =
            scan_windows(|dict| Some((int(dict, unsafe { kCGWindowNumber })?, size(dict)?)));
        let records = scan_windows(|_| Some(())).len();
        assert!(
            records == 0 || !decoded.is_empty(),
            "窗口号 / 尺寸一个都读不出来"
        );

        let me = std::process::id();
        assert!(list_windows(me).iter().all(|w| w.pid != me));
        // 私有接口在当前系统上应可用；用不了时也只是退回「交给取帧时再判」。
        if let Some(first) = decoded.first() {
            let _ = spaces::of(first.0 as u32);
        }
        assert!(list_windows(0)
            .iter()
            .all(|w| w.width >= 80 && w.height >= 80));
    }

    #[test]
    fn offscreen_windows_on_other_spaces_stay_capturable() {
        let visible: HashSet<u64> = [258].into_iter().collect();
        // 全屏的 StablEdge 占着 258，别的窗口在桌面 1：在别的 Space，取得到画面。
        assert_eq!(
            offscreen_kind(false, Some(&[1]), &visible),
            Offscreen::OtherSpace
        );
        // 和在屏窗口同一个 Space 却不在屏 = 最小化。
        assert_eq!(
            offscreen_kind(false, Some(&[258]), &visible),
            Offscreen::Unavailable
        );
        // 没有 Space（最小化）、应用被隐藏：取不到。
        assert_eq!(
            offscreen_kind(false, Some(&[]), &visible),
            Offscreen::Unavailable
        );
        assert_eq!(
            offscreen_kind(true, Some(&[1]), &visible),
            Offscreen::Unavailable
        );
        // 私有接口不可用：交给取帧时再判。
        assert_eq!(offscreen_kind(false, None, &visible), Offscreen::OtherSpace);
    }
}
