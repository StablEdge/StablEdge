//! UTF-16 字符串收发。

use std::iter::once;
use windows::Win32::UI::Shell::SHStrDupW;
use windows_core::{Result, PCWSTR, PWSTR};

/// 以 NUL 结尾的 UTF-16，调用方要让它活过整个系统调用。
pub fn to_wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(once(0)).collect()
}

/// 读调用方传进来的路径；空指针或非法 UTF-16 返回 `None`。
pub fn from_pcwstr(text: &PCWSTR) -> Option<String> {
    if text.is_null() {
        return None;
    }
    // SAFETY: 指针已判非空；COM 约定传入的是以 NUL 结尾、在本次调用期间有效的字符串。
    unsafe { text.to_string() }.ok()
}

/// 交给调用方的字符串必须用 CoTaskMemAlloc 分配，由调用方 CoTaskMemFree。
pub fn co_task_string(text: &str) -> Result<PWSTR> {
    let wide = to_wide(text);
    // SAFETY: `wide` 以 NUL 结尾并活到调用结束；SHStrDupW 复制一份新内存，不保留这个指针。
    unsafe { SHStrDupW(PCWSTR(wide.as_ptr())) }
}
