//! Windows 控制台探测（只在 Windows 编译）。每个函数拿不到结果时返回「不知道」
//! （`None` / `false`），由调用方按 `console_kind` 的规则处理。

use windows_sys::Wdk::System::SystemServices::RtlGetVersion;
use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Console::{
    GetConsoleMode, GetConsoleOutputCP, GetConsoleProcessList, GetConsoleWindow, GetStdHandle,
    SetConsoleMode, ENABLE_VIRTUAL_TERMINAL_PROCESSING, STD_OUTPUT_HANDLE,
};
use windows_sys::Win32::System::SystemInformation::OSVERSIONINFOW;
use windows_sys::Win32::UI::WindowsAndMessaging::{GetClassNameW, IsWindowVisible};

/// conhost 自己画的控制台窗口的窗口类。ConPTY（Windows Terminal、VS Code 等）背后的是隐藏的
/// `PseudoConsoleWindow`，不算。
const CONHOST_WINDOW_CLASS: &str = "ConsoleWindowClass";
/// 读窗口类名的缓冲（UTF-16 单元）；类名最长 256，这里只需比对上面那个短名字。
const CLASS_NAME_CAP: usize = 64;
/// 查控制台进程列表时最多收几个 pid：只关心是不是 1，返回值是实际总数。
const PROCESS_LIST_CAP: usize = 8;
/// `RtlGetVersion` 成功。
const STATUS_SUCCESS: i32 = 0;

fn stdout_handle() -> Option<HANDLE> {
    // SAFETY: 只读取本进程的标准输出句柄。
    let handle = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
    (!handle.is_null() && handle != INVALID_HANDLE_VALUE).then_some(handle)
}

/// 打开（或确认已打开）标准输出的虚拟终端处理。`None`：标准输出不是控制台。
pub fn enable_vt() -> Option<bool> {
    let handle = stdout_handle()?;
    let mut mode = 0;
    // SAFETY: handle 有效，mode 是本地变量。
    if unsafe { GetConsoleMode(handle, &mut mode) } == 0 {
        return None;
    }
    if mode & ENABLE_VIRTUAL_TERMINAL_PROCESSING != 0 {
        return Some(true);
    }
    // SAFETY: 同上；crossterm 进全屏时也会打开这一位。
    Some(unsafe { SetConsoleMode(handle, mode | ENABLE_VIRTUAL_TERMINAL_PROCESSING) } != 0)
}

/// 真实的 Windows build 号（`RtlGetVersion` 不受兼容性清单影响）。
pub fn build_number() -> Option<u32> {
    let mut info = OSVERSIONINFOW {
        dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
        ..OSVERSIONINFOW::default()
    };
    // SAFETY: info 已按要求填好结构大小。
    let status = unsafe { RtlGetVersion(&mut info) };
    (status == STATUS_SUCCESS).then_some(info.dwBuildNumber)
}

/// 控制台窗口是不是 conhost 自己画的可见窗口。
pub fn conhost_window() -> bool {
    // SAFETY: 无参数；没有控制台窗口时返回空。
    let hwnd = unsafe { GetConsoleWindow() };
    if hwnd.is_null() {
        return false;
    }
    // SAFETY: hwnd 来自 GetConsoleWindow。
    if unsafe { IsWindowVisible(hwnd) } == 0 {
        return false;
    }
    let mut name = [0u16; CLASS_NAME_CAP];
    // SAFETY: 缓冲长度如实传入。
    let len = unsafe { GetClassNameW(hwnd, name.as_mut_ptr(), name.len() as i32) };
    let Ok(len) = usize::try_from(len) else {
        return false;
    };
    len > 0 && String::from_utf16_lossy(&name[..len]) == CONHOST_WINDOW_CLASS
}

/// 挂在本控制台上的进程数（双击启动时只有本进程）。`None`：没有控制台。
pub fn console_process_count() -> Option<u32> {
    let mut pids = [0u32; PROCESS_LIST_CAP];
    // SAFETY: 缓冲长度如实传入；缓冲不够时只返回总数，不写越界。
    let count = unsafe { GetConsoleProcessList(pids.as_mut_ptr(), pids.len() as u32) };
    (count > 0).then_some(count)
}

/// 控制台输出代码页（936 等）。`None`：没有控制台。
pub fn output_codepage() -> Option<u32> {
    // SAFETY: 无参数。
    let codepage = unsafe { GetConsoleOutputCP() };
    (codepage != 0).then_some(codepage)
}
