//! Linux 上拉起浏览器，并把两条 CDP 管道作为 3 号、4 号文件描述符交给它。对外和
//! `launcher.rs`（Windows）是同一套接口。
//!
//! Chromium 的 `--remote-debugging-pipe` 从 3 号读、往 4 号写。Linux 上描述符本来就能传给
//! 子进程，所以做法比 Windows 直接：在子进程里（`fork` 之后、`exec` 之前）把两条管道的浏览器端
//! 摆到 3 号和 4 号，再把 5 号以上的全部标成「执行时关闭」。
//!
//! 传过去的只有五个：0 号、1 号接 `/dev/null`，2 号接日志文件（没有就也是 `/dev/null`），
//! 3 号、4 号是管道。宿主别的描述符即使没带「执行时关闭」标记，也到不了浏览器。标记用的是
//! `close_range` 的 `CLOSE_RANGE_CLOEXEC`（内核 5.11 起有）；内核不认时启动失败，不退回成
//! 「不管了、照样起」，报错里直接说内核太旧（见 `explain_spawn_error`）。
//!
//! 摆描述符不用「关掉」而用「标记」：标准库靠一条带同样标记的内部管道把 `exec` 失败的原因
//! 报回来，关掉它的话「程序不存在」会被当成启动成功。

use super::child::EdgeChild;
use super::process::EdgeMode;
use crate::process::{host_job, no_window};
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Chromium 约定的两个描述符号（它源码里的 `kReadFD` / `kWriteFD`，出处见
/// `docs/agent-browser-edge-cdp.md`）。
const BROWSER_READS_FD: RawFd = 3;
const BROWSER_WRITES_FD: RawFd = 4;
/// 浏览器端先各复制一份到这个号以上，子进程里从副本往 3 号、4 号摆，源和目标就不会是同一个号。
const LOWEST_COPY_FD: RawFd = 10;
/// 交给浏览器的是 0～4 号，从这个号起一律不传。
const FIRST_FD_NOT_PASSED: libc::c_long = 5;
/// `close_range` 的上界，内核按无符号 32 位整数收，这是它的最大值（`~0U`）。
/// 只出 64 位包：32 位目标上 `c_long` 只有 32 位，这个字面量放不下，会直接编不过（不会悄悄算错）。
const HIGHEST_FD: libc::c_long = 0xFFFF_FFFF;
/// `close_range` 的标志：不关，只标成「执行时关闭」。出处：内核头文件 `linux/close_range.h`。
const CLOSE_RANGE_CLOEXEC: libc::c_long = 1 << 2;
/// 用得了 `CLOSE_RANGE_CLOEXEC` 的最低内核版本，写进报错里。
const MIN_KERNEL: &str = "5.11";
/// `pipe2` 填之前的占位值。
const UNSET_FD: RawFd = -1;
const PIPE_ENDS: usize = 2;

/// Linux 上没有单独的「进程树句柄」：整个进程组由 [`EdgeChild`] 结束。这个类型造不出值，只为让
/// [`SpawnedEdge`] 的字段和 Windows 那份一致，`process.rs` 不用分平台写。
pub enum NoTreeGuard {}

impl NoTreeGuard {
    /// 与 Windows Job 的同名方法签名一致，让 `process.rs` 启动失败时拍现场那段不用分平台写；
    /// 造不出值，所以永远走不到。
    pub fn active_processes(&self) -> io::Result<u32> {
        match *self {}
    }
}

/// 拉起成功的浏览器：进程、宿主侧管道两端。
pub struct SpawnedEdge {
    pub child: EdgeChild,
    /// Linux 上总是 `None`，见 [`NoTreeGuard`]。
    pub job: Option<NoTreeGuard>,
    /// 宿主写、浏览器从 3 号读。
    pub to_browser: File,
    /// 浏览器往 4 号写、宿主读。
    pub from_browser: File,
}

/// 登记给看门进程时用哪个类别：用户看得见的专用 Chrome 一类，其余（后台浏览器）一类。
pub fn watch_kind(mode: EdgeMode) -> &'static str {
    match mode {
        EdgeMode::Visible => host_job::KIND_SHARED_BROWSER,
        EdgeMode::Headless | EdgeMode::WindowedOffscreen => host_job::KIND_AGENT_BROWSER,
    }
}

/// 拉起浏览器：自立进程组，按 `kind`（见 [`watch_kind`]）登记给看门进程（宿主被强杀时由它按组
/// 带走）。`env` 是要额外设的环境变量（见 `flavor::launch_env`），只在宿主的环境上增补，
/// 别的照传。
pub fn spawn_with_pipes(
    exe: &Path,
    args: &[String],
    stderr: Option<File>,
    kind: &'static str,
    env: &[(&'static str, PathBuf)],
) -> io::Result<SpawnedEdge> {
    let (browser_reads, host_writes) = pipe_pair()?;
    let (host_reads, browser_writes) = pipe_pair()?;
    let reads_copy = copy_at_or_above(&browser_reads, LOWEST_COPY_FD)?;
    let writes_copy = copy_at_or_above(&browser_writes, LOWEST_COPY_FD)?;
    let (reads_fd, writes_fd) = (reads_copy.as_raw_fd(), writes_copy.as_raw_fd());

    let mut command = Command::new(exe);
    no_window::apply_std(&mut command);
    command
        .args(args)
        .envs(env.iter().map(|(name, value)| (*name, value)))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(stderr.map_or_else(Stdio::null, Stdio::from))
        .process_group(host_job::OWN_PROCESS_GROUP);
    // SAFETY: 闭包在 `fork` 出来的子进程里、`exec` 之前跑，只做 `dup2` 和一次系统调用，不分配
    // 内存、不拿锁；捕获的是两个整数。
    unsafe {
        command.pre_exec(move || hand_over(reads_fd, writes_fd));
    }
    let spawned = command.spawn();
    // 浏览器端的四个描述符必须立刻关掉：只要宿主还握着，浏览器退出后读线程就等不到结尾。
    // 原来那两个留到这里才关，是为了让 3 号、4 号在启动期间一直有人占着（见 `hand_over`）。
    drop((browser_reads, browser_writes, reads_copy, writes_copy));
    let child = spawned.map_err(explain_spawn_error)?;
    host_job::watch_pid(Some(child.id()), kind);
    Ok(SpawnedEdge {
        child: EdgeChild::new(child),
        job: None,
        to_browser: File::from(host_writes),
        from_browser: File::from(host_reads),
    })
}

/// 把「内核太旧」从一个错误号换成人能看懂的话；别的错误原样返回。
///
/// 子进程里（`hand_over`）出的错只有错误号能传回来。`ENOSYS` 是内核根本没有 `close_range`
/// （5.9 之前），`EINVAL` 是有这个调用但不认「只标记」的标志（5.9、5.10）。启动过程里别的步骤
/// 正常不会报这两个号，所以话里说「多半」，并把原始错误附在后面。
fn explain_spawn_error(error: io::Error) -> io::Error {
    match error.raw_os_error() {
        Some(libc::ENOSYS | libc::EINVAL) => io::Error::new(
            io::ErrorKind::Unsupported,
            format!(
                "多半是系统内核太旧：启动浏览器需要 Linux 内核 {MIN_KERNEL} 或更新（可用 uname -r 查看），\
                 请升级系统后再试。原始错误：{error}"
            ),
        ),
        _ => error,
    }
}

/// 在子进程里跑：把管道摆到 3 号、4 号，其余的标成不传。
///
/// 标准库报告 `exec` 失败用的那条内部管道也在子进程里，`dup2` 不能盖到它头上。宿主里 3 号、
/// 4 号要么早就被别的东西占着，要么被我们最先建的那条管道占了、一直占到启动返回，所以它拿到的
/// 号正常不会是 3 或 4。唯一的例外是别的线程恰好在这几微秒里关掉了自己占着的 3 号或 4 号；
/// 那时程序起不来会被当成「起来了」，随后由退出看门和管道读到结尾发现，报成启动失败。
fn hand_over(reads: RawFd, writes: RawFd) -> io::Result<()> {
    place(reads, BROWSER_READS_FD)?;
    place(writes, BROWSER_WRITES_FD)?;
    // SAFETY: 参数都是整数；只改本进程描述符上的标记。
    let result = unsafe {
        libc::syscall(
            libc::SYS_close_range,
            FIRST_FD_NOT_PASSED,
            HIGHEST_FD,
            CLOSE_RANGE_CLOEXEC,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

/// `dup2` 出来的描述符不带「执行时关闭」标记，正是要传给浏览器的样子。
fn place(from: RawFd, to: RawFd) -> io::Result<()> {
    loop {
        // SAFETY: 两个参数都是整数；`from` 是调用方还开着的描述符。
        if unsafe { libc::dup2(from, to) } == to {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

/// 一条匿名管道，返回（读端，写端）。两端都带「执行时关闭」标记：宿主同时在起的别的子进程
/// 拿不到它们。
fn pipe_pair() -> io::Result<(OwnedFd, OwnedFd)> {
    let mut ends: [RawFd; PIPE_ENDS] = [UNSET_FD; PIPE_ENDS];
    // SAFETY: `ends` 正好放得下 `pipe2` 要写的两个描述符。
    if unsafe { libc::pipe2(ends.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let [read, write] = ends;
    // SAFETY: 内核刚返回的两个新描述符，没有别的所有者。
    Ok(unsafe { (OwnedFd::from_raw_fd(read), OwnedFd::from_raw_fd(write)) })
}

/// 复制一个描述符，新号不小于 `lowest`，带「执行时关闭」标记。
fn copy_at_or_above(fd: &OwnedFd, lowest: RawFd) -> io::Result<OwnedFd> {
    // SAFETY: 参数都是整数；`fd` 在调用期间一直开着。
    let copy = unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_DUPFD_CLOEXEC, lowest) };
    if copy < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: 内核刚返回的新描述符，没有别的所有者。
    Ok(unsafe { OwnedFd::from_raw_fd(copy) })
}

#[cfg(test)]
#[path = "launcher_linux_tests.rs"]
mod tests;
