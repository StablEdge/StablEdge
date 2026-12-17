//! 转发器只能由程序通过管道（或文件）启动（GUI 壳协议 §1.3）：stdin / stdout 缺句柄，或者是控制台，
//! 就不转发，往 stderr 写一句提示后以 `EXIT_NOT_PIPED` 退出，不静默挂住。
//!
//! 图形版 release 是 GUI 子系统，在 cmd 里直接敲时没有继承到任何句柄：先挂到启动它的控制台上再写提示，
//! 挂不上就只退出。

use std::io::{IsTerminal, Write};

use super::codes::NOT_PIPED_KEY;
use crate::i18n::t;

/// stdin 和 stdout 都是管道或文件。
pub(super) fn piped() -> bool {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    !(stdin.is_terminal() || stdout.is_terminal() || missing(&stdin) || missing(&stdout))
}

/// 写「只能由程序通过管道启动」的提示（写不出去也不管）。
pub(super) fn explain_not_piped() {
    attach_parent();
    let _ = writeln!(std::io::stderr(), "{}", t(NOT_PIPED_KEY));
}

/// 句柄缺失：GUI 子系统进程没有继承到标准句柄时是空句柄或无效句柄。
#[cfg(windows)]
fn missing(stream: &impl std::os::windows::io::AsRawHandle) -> bool {
    /// `INVALID_HANDLE_VALUE`。
    const INVALID_HANDLE: isize = -1;
    let raw = stream.as_raw_handle();
    raw.is_null() || raw as isize == INVALID_HANDLE
}

#[cfg(not(windows))]
fn missing<T>(_stream: &T) -> bool {
    false
}

#[cfg(windows)]
fn attach_parent() {
    use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
    // SAFETY: 参数是常量进程号，没有指针；失败只返回 0（已有控制台或父进程没有控制台），这里不关心结果。
    unsafe {
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

#[cfg(not(windows))]
fn attach_parent() {}
