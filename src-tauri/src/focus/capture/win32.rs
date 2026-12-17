//! Windows 实现：`EnumWindows` 列顶层窗，`PrintWindow` 取单窗画面。

use super::{file_name, CaptureError, ScreenRect, WindowInfo};
use std::collections::HashSet;
use std::ffi::c_void;
use windows::core::BOOL;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetAncestor, GetWindow, GetWindowLongW, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, GA_ROOTOWNER, GWL_EXSTYLE,
    GW_OWNER, PW_RENDERFULLCONTENT, WS_EX_TOOLWINDOW,
};

fn wide_to_string(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

fn window_title(hwnd: HWND) -> String {
    let mut buf = [0u16; 512];
    // SAFETY: buf 有效且长度按元素数传入。
    let len = unsafe { GetWindowTextW(hwnd, &mut buf) };
    if len <= 0 {
        return String::new();
    }
    wide_to_string(&buf[..len as usize])
}

fn process_image_path(pid: u32) -> Option<String> {
    // SAFETY: 标准 Win32 调用；句柄在函数末尾关闭。
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let result = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(buf.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(handle);
        result.ok()?;
        Some(wide_to_string(&buf[..len as usize]))
    }
}

/// UWP 挂起的窗口、其它虚拟桌面上的窗口都是"可见但被 DWM 隐藏"，用户看不到，不列。
fn is_cloaked(hwnd: HWND) -> bool {
    use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    let mut cloaked = 0u32;
    // SAFETY: hwnd 是枚举中的存活窗口；输出缓冲大小与类型一致。
    let result = unsafe {
        DwmGetWindowAttribute(
            hwnd.0 as windows_sys::Win32::Foundation::HWND,
            DWMWA_CLOAKED as u32,
            (&mut cloaked as *mut u32).cast(),
            std::mem::size_of::<u32>() as u32,
        )
    };
    result >= 0 && cloaked != 0
}

fn window_rect(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    // SAFETY: 只读查询。
    unsafe { GetWindowRect(hwnd, &mut rect) }.ok()?;
    Some(rect)
}

/// 这扇顶层窗是不是任务栏上那种用户会去切换的应用窗。
fn classify(hwnd: HWND, own_pid: u32) -> Option<WindowInfo> {
    // SAFETY: 只读查询。
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() {
            return None;
        }
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if ex_style & WS_EX_TOOLWINDOW.0 != 0 {
            return None;
        }
        // 有主人的是对话框、下拉层；它们跟着主窗走，锁定主窗就够了。
        if GetWindow(hwnd, GW_OWNER).is_ok_and(|owner| !owner.is_invalid()) {
            return None;
        }
    }
    if is_cloaked(hwnd) {
        return None;
    }
    let title = window_title(hwnd);
    if title.trim().is_empty() {
        return None;
    }
    let mut pid = 0u32;
    // SAFETY: pid 指针有效。
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if pid == 0 || pid == own_pid {
        return None;
    }
    let rect = window_rect(hwnd)?;
    let process_name = process_image_path(pid)
        .map(|path| file_name(&path).to_owned())
        .unwrap_or_default();
    Some(WindowInfo {
        hwnd: hwnd.0 as i64,
        title,
        process_name,
        pid,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
        // SAFETY: 只读查询。
        minimized: unsafe { IsIconic(hwnd) }.as_bool(),
    })
}

struct EnumState {
    own_pid: u32,
    found: Vec<WindowInfo>,
}

unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: lparam 是本次 EnumWindows 调用栈上的 `EnumState` 指针。
    let state = unsafe { &mut *(lparam.0 as *mut EnumState) };
    if let Some(window) = classify(hwnd, state.own_pid) {
        state.found.push(window);
    }
    BOOL(1)
}

pub(super) fn list_windows(own_pid: u32) -> Vec<WindowInfo> {
    let mut state = EnumState {
        own_pid,
        found: Vec::new(),
    };
    // SAFETY: 回调只在本调用期间使用 state。
    let _ = unsafe { EnumWindows(Some(enum_proc), LPARAM(&mut state as *mut _ as isize)) };
    state.found
}

fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    // SAFETY: pid 指针有效；句柄失效时调用只是返回 0。
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

fn raw_hwnd(raw: i64) -> HWND {
    HWND(raw as isize as *mut c_void)
}

/// 所有者链的根窗口；查不到为 `None`。
fn root_owner(hwnd: HWND) -> Option<HWND> {
    // SAFETY: 只读查询；句柄失效时返回空句柄。
    let root = unsafe { GetAncestor(hwnd, GA_ROOTOWNER) };
    (!root.is_invalid()).then_some(root)
}

struct RectState<'a> {
    hwnds: &'a HashSet<i64>,
    pids: &'a HashSet<u32>,
    found: Vec<ScreenRect>,
}

impl RectState<'_> {
    /// 句柄或所有者链根窗口在 `hwnds` 里（终端版所在的窗口及它弹出的窗），或所属进程在 `pids` 里。
    fn covers(&self, hwnd: HWND) -> bool {
        if self.hwnds.contains(&(hwnd.0 as i64)) || self.pids.contains(&window_pid(hwnd)) {
            return true;
        }
        !self.hwnds.is_empty()
            && root_owner(hwnd).is_some_and(|root| self.hwnds.contains(&(root.0 as i64)))
    }
}

unsafe extern "system" fn rect_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: lparam 是本次 EnumWindows 调用栈上的 `RectState` 指针。
    let state = unsafe { &mut *(lparam.0 as *mut RectState<'_>) };
    // SAFETY: 只读查询。
    let shown = unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() };
    if shown && !is_cloaked(hwnd) && state.covers(hwnd) {
        if let Some(rect) = window_rect(hwnd).filter(|r| r.right > r.left && r.bottom > r.top) {
            state.found.push(ScreenRect {
                left: rect.left,
                top: rect.top,
                right: rect.right,
                bottom: rect.bottom,
            });
        }
    }
    BOOL(1)
}

pub(super) fn visible_window_rects(hwnds: &HashSet<i64>, pids: &HashSet<u32>) -> Vec<ScreenRect> {
    if hwnds.is_empty() && pids.is_empty() {
        return Vec::new();
    }
    let mut state = RectState {
        hwnds,
        pids,
        found: Vec::new(),
    };
    // SAFETY: 回调只在本调用期间使用 state。
    let _ = unsafe { EnumWindows(Some(rect_proc), LPARAM(&mut state as *mut _ as isize)) };
    state.found
}

pub(super) fn window_process_id(raw: i64) -> u32 {
    if raw == 0 {
        return 0;
    }
    window_pid(raw_hwnd(raw))
}

pub(super) fn root_owner_window(raw: i64) -> Option<i64> {
    let hwnd = raw_hwnd(raw);
    // SAFETY: 只读查询；句柄可能已失效，IsWindow 正是用来判断这个的。
    if raw == 0 || !unsafe { IsWindow(Some(hwnd)) }.as_bool() {
        return None;
    }
    root_owner(hwnd).map(|root| root.0 as i64)
}

pub(super) fn capture_window(raw: i64) -> Result<image::RgbaImage, CaptureError> {
    let hwnd = raw_hwnd(raw);
    let failed = |reason: &str| CaptureError::Failed(reason.to_owned());
    // SAFETY: 只读查询；句柄可能已失效，IsWindow 正是用来判断这个的。
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return Err(CaptureError::Gone("这扇窗口已经关闭了".to_owned()));
        }
        if IsIconic(hwnd).as_bool() {
            return Err(CaptureError::Hidden);
        }
    }
    let rect = window_rect(hwnd).ok_or_else(|| failed("取不到窗口位置"))?;
    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    if width <= 0 || height <= 0 {
        return Err(CaptureError::Hidden);
    }
    crate::screen_capture::win32::render_rgba(width as u32, height as u32, |mem, _, _, _| {
        // SAFETY: hwnd 刚经 IsWindow 确认存活；mem 在回调期间有效且已选入目标位图。
        unsafe { PrintWindow(hwnd, mem, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)) }.as_bool()
    })
    .map_err(|reason| CaptureError::Failed(format!("抓取窗口失败：{reason}")))
}
