//! 看门进程用到的几个 Linux 系统调用。宿主没有直接依赖 `libc`，照 `process_tree.rs`
//! 的做法手写声明；这里的每个函数都只传整数，不传指针。

use std::ffi::c_long;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};

const SIGHUP: i32 = 1;
const SIGINT: i32 = 2;
const SIGKILL: i32 = 9;
const SIGPIPE: i32 = 13;
const SIGTERM: i32 = 15;
/// 信号 0：不真的发信号，只检查目标在不在。
const PROBE_SIGNAL: i32 = 0;
const ESRCH: i32 = 3;
const SIG_IGN: usize = 1;
/// `pidfd_send_signal`，内核 5.1 加入。编号出处：内核头文件 `asm/unistd_64.h`（x86_64）的
/// `__NR_pidfd_send_signal`。
const SYS_PIDFD_SEND_SIGNAL: c_long = 424;
/// `pidfd_open`，内核 5.3 加入。编号出处同上，`__NR_pidfd_open`。
const SYS_PIDFD_OPEN: c_long = 434;
// 首版只出 x86_64。这两个编号在 `asm-generic/unistd.h`（aarch64 用的那份）里也是 424 和
// 434；出别的架构前要对着那个架构的头文件再核一次。
const NO_FLAGS: c_long = 0;
const NO_SIGINFO: c_long = 0;
/// 宿主一死就该动手，这些信号不该先把看门进程带走（比如终端里按 Ctrl+C，或有人按名字
/// 给两个进程都发了终止信号）。
const IGNORED_SIGNALS: [i32; 4] = [SIGHUP, SIGINT, SIGTERM, SIGPIPE];
const SMALLEST_KILLABLE_GROUP: i32 = 2;

unsafe extern "C" {
    fn kill(pid: i32, signal: i32) -> i32;
    fn getpgid(pid: i32) -> i32;
    fn getppid() -> i32;
    fn signal(signum: i32, handler: usize) -> usize;
    fn syscall(number: c_long, ...) -> c_long;
}

pub(super) fn ignore_termination_signals() {
    for signum in IGNORED_SIGNALS {
        // SAFETY: 只把处理方式设成「忽略」，不安装回调。
        unsafe { signal(signum, SIG_IGN) };
    }
}

pub(super) fn parent_pid() -> i32 {
    // SAFETY: 无参数，总是成功。
    unsafe { getppid() }
}

/// 给进程开一个文件描述符。之后经它发信号只会发给这个进程本身，进程号被别人复用也不会发错。
pub(super) fn open_process(pid: i32) -> io::Result<OwnedFd> {
    // SAFETY: 两个参数都是整数。
    let fd = unsafe { syscall(SYS_PIDFD_OPEN, c_long::from(pid), NO_FLAGS) };
    let fd = RawFd::try_from(fd).ok().filter(|fd| *fd >= 0);
    match fd {
        // SAFETY: 内核刚返回的新描述符，没有别的所有者。
        Some(fd) => Ok(unsafe { OwnedFd::from_raw_fd(fd) }),
        None => Err(io::Error::last_os_error()),
    }
}

fn signal_process(process: &OwnedFd, signum: i32) -> io::Result<()> {
    // SAFETY: 参数都是整数；siginfo 传空。
    let result = unsafe {
        syscall(
            SYS_PIDFD_SEND_SIGNAL,
            c_long::from(process.as_raw_fd()),
            c_long::from(signum),
            NO_SIGINFO,
            NO_FLAGS,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

/// 这个进程还占着它的进程号（活着，或已退出但还没被回收）。
pub(super) fn still_holds_pid(process: &OwnedFd) -> bool {
    signal_process(process, PROBE_SIGNAL).is_ok()
}

pub(super) fn kill_process(process: &OwnedFd) -> io::Result<()> {
    signal_process(process, SIGKILL)
}

fn probe(target: i32) -> bool {
    // SAFETY: 信号 0 不影响任何进程。
    if unsafe { kill(target, PROBE_SIGNAL) } == 0 {
        return true;
    }
    // 没权限（EPERM）也说明目标存在；只有 ESRCH 才是不存在。
    io::Error::last_os_error().raw_os_error() != Some(ESRCH)
}

/// 现在有没有进程用着这个进程号。
pub(super) fn pid_in_use(pid: i32) -> bool {
    pid >= SMALLEST_KILLABLE_GROUP && probe(pid)
}

/// 这个进程组里还有没有成员。
pub(super) fn group_has_members(group: i32) -> bool {
    group >= SMALLEST_KILLABLE_GROUP && probe(-group)
}

pub(super) fn leads_own_group(pid: i32) -> bool {
    // SAFETY: 只传整数。
    unsafe { getpgid(pid) == pid }
}

/// 结束整个进程组。组里已经没人不算失败。
pub(super) fn kill_group(group: i32) -> io::Result<()> {
    if group < SMALLEST_KILLABLE_GROUP {
        return Err(io::Error::other("refusing to signal a reserved group"));
    }
    // SAFETY: 只传整数；负数表示发给整个组，组号已排除 0 和 1。
    if unsafe { kill(-group, SIGKILL) } != 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(ESRCH) {
            return Err(error);
        }
    }
    Ok(())
}
