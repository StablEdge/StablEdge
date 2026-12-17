//! exec 之前恢复信号状态。
//!
//! 被忽略的信号和信号屏蔽字都会跨 exec 继承下去，所以要在 exec 前改回来：
//! - SIGPIPE：Rust 标准库在进入 main 之前把它设成了 SIG_IGN（这样写断开的管道
//!   得到 EPIPE 而不是被信号杀掉）。不改回来的话，目标程序也一直忽略 SIGPIPE，
//!   `yes | head` 这类管道在读端退出后写端不会结束，只会不停地拿到 EPIPE。
//! - 信号屏蔽字：从宿主继承而来。宿主若屏蔽了 SIGTERM / SIGINT，沙箱里的程序就
//!   收不到宿主发来的终止信号，宿主以为发过了，程序其实还在跑。
//!
//! 其他信号的处理方式（比如宿主有意忽略的 SIGINT）保持继承，不替宿主做决定。
//! 内层和外层都要调：外层恢复后 bwrap 拿到的是默认状态，但 bwrap 执行的内层又是
//! Rust 程序，标准库会再把 SIGPIPE 设成忽略。

use std::io;

use crate::error::SbxError;

fn failed(stage: &str) -> SbxError {
    let err = io::Error::last_os_error();
    SbxError::SignalResetFailed(format!("{stage} 失败：{err}"))
}

/// 把 SIGPIPE 恢复成默认处理方式，并清空信号屏蔽字。
pub fn reset() -> Result<(), SbxError> {
    // SAFETY: 只改本进程 SIGPIPE 的处理方式，SIG_DFL 不涉及任何用户态回调。
    // 此时启动器是单线程的，不存在别的线程同时改信号处理。
    let previous = unsafe { libc::signal(libc::SIGPIPE, libc::SIG_DFL) };
    if previous == libc::SIG_ERR {
        return Err(failed("恢复 SIGPIPE 的默认处理"));
    }

    // SAFETY: sigset_t 是纯数据结构，全零是合法初值，随后由 sigemptyset 正式初始化。
    let mut empty: libc::sigset_t = unsafe { std::mem::zeroed() };
    // SAFETY: empty 是栈上有效的 sigset_t，sigemptyset 只写这块内存。
    if unsafe { libc::sigemptyset(&mut empty) } != 0 {
        return Err(failed("初始化空信号集"));
    }
    // SAFETY: empty 已初始化；不需要旧屏蔽字，第三个参数传空指针是允许的。
    // 单线程进程里 sigprocmask 和 pthread_sigmask 等价。
    if unsafe { libc::sigprocmask(libc::SIG_SETMASK, &empty, std::ptr::null_mut()) } != 0 {
        return Err(failed("清空信号屏蔽字"));
    }
    Ok(())
}
