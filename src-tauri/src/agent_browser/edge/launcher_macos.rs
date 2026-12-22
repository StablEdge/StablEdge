//! macOS：拉起 Chromium 系浏览器，并把两条 CDP 管道作为 fd 3 / 4 交给它（保护清单 §51）。
//!
//! domode 的 `launcher.rs` 是 Windows 专用实现（`CreateProcessW` + CRT 句柄表 + Job Object）。
//! POSIX 上 fd 继承是原生的：Chromium 的 `--remote-debugging-pipe` 直接从 fd 3 读、往 fd 4 写
//! （Puppeteer / Playwright 在 mac、Linux 上同样这样传）。接口与 Windows 版一致：
//! `spawn_with_pipes(exe, args, stderr) -> SpawnedEdge { child, job, to_browser, from_browser }`。
//!
//! 继承范围（对应 Windows 版的句柄白名单）：`pre_exec` 里给 fd 5 及以上全部补上 `FD_CLOEXEC`
//! （宿主里 C 库或继承来的 fd 未必带它），只有 stdio 与 `dup2` 到 3 / 4 的两条管道留给浏览器。
//! 补标志而不是 close：std 用来回报 exec 失败的那条管道本身带 CLOEXEC，不能关。

use super::child::EdgeChild;
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, OwnedFd};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};

/// Chromium `--remote-debugging-pipe` 约定：浏览器从 fd 3 读、往 fd 4 写。
pub(super) const BROWSER_READ_FD: libc::c_int = 3;
pub(super) const BROWSER_WRITE_FD: libc::c_int = 4;
/// `pre_exec` 里先把两端挪到这个编号以上，避免源 fd 恰好是 3 / 4 时互相覆盖。
const SCRATCH_FD_FLOOR: libc::c_int = 10;
/// 第一个不该留给浏览器的 fd。
const FIRST_PRIVATE_FD: libc::c_int = 5;
/// 补 CLOEXEC 时扫描的 fd 上限（`RLIMIT_NOFILE` 可能是无穷大）。
const MAX_SCANNED_FD: libc::c_int = 65_536;

/// 当前进程可能打开的最大 fd 编号 + 1（在 fork 之前算好，`pre_exec` 里只读这个数）。
fn fd_scan_limit() -> libc::c_int {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return MAX_SCANNED_FD;
    }
    libc::c_int::try_from(limit.rlim_cur)
        .unwrap_or(MAX_SCANNED_FD)
        .clamp(FIRST_PRIVATE_FD, MAX_SCANNED_FD)
}

/// mac 上没有 Job Object；占位类型让 `SpawnedEdge` / `EdgeProcess` 的字段与 Windows 版同形。
#[derive(Debug)]
pub struct NoJob;

/// 与 `KillOnDropJob` 同名的两个方法（0.4.6 起 `process` / `leftover` 会调用）。mac 上 Job 恒为
/// `None`，这两个不会真被调到；结束 = 无事可做，活跃进程数 = 0（保护清单 §62）。
#[allow(dead_code)]
impl NoJob {
    pub fn terminate(&self, _exit_code: u32) -> io::Result<()> {
        Ok(())
    }

    pub fn active_processes(&self) -> io::Result<u32> {
        Ok(0)
    }
}

/// 拉起成功的浏览器：进程、（mac 上恒为 `None` 的）Job、宿主侧管道两端。
pub struct SpawnedEdge {
    pub child: EdgeChild,
    pub job: Option<NoJob>,
    /// 宿主写、浏览器从 fd 3 读。
    pub to_browser: File,
    /// 浏览器往 fd 4 写、宿主读。
    pub from_browser: File,
}

pub fn spawn_with_pipes(
    exe: &Path,
    args: &[String],
    stderr: Option<File>,
) -> io::Result<SpawnedEdge> {
    let (browser_reads, host_writes) = std::io::pipe()?;
    let (host_reads, browser_writes) = std::io::pipe()?;
    let browser_reads = OwnedFd::from(browser_reads);
    let browser_writes = OwnedFd::from(browser_writes);
    let read_fd = browser_reads.as_raw_fd();
    let write_fd = browser_writes.as_raw_fd();
    let scan_limit = fd_scan_limit();

    let mut command = Command::new(exe);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(stderr.map_or_else(Stdio::null, Stdio::from));
    // SAFETY: 闭包只调用 async-signal-safe 的 fcntl / dup2，不分配内存、不加锁。
    unsafe {
        command.pre_exec(move || {
            let read = libc::fcntl(read_fd, libc::F_DUPFD_CLOEXEC, SCRATCH_FD_FLOOR);
            let write = libc::fcntl(write_fd, libc::F_DUPFD_CLOEXEC, SCRATCH_FD_FLOOR);
            if read < 0 || write < 0 {
                return Err(io::Error::last_os_error());
            }
            // dup2 得到的新 fd 不带 CLOEXEC，正好留给浏览器；scratch 副本随 exec 关闭。
            if libc::dup2(read, BROWSER_READ_FD) < 0 || libc::dup2(write, BROWSER_WRITE_FD) < 0 {
                return Err(io::Error::last_os_error());
            }
            for fd in FIRST_PRIVATE_FD..scan_limit {
                let flags = libc::fcntl(fd, libc::F_GETFD);
                if flags >= 0 && flags & libc::FD_CLOEXEC == 0 {
                    libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
                }
            }
            Ok(())
        });
    }
    let child = command.spawn()?;
    // 浏览器端的副本必须立刻关掉：只要宿主还握着它们，浏览器退出后读线程就等不到 EOF。
    drop((browser_reads, browser_writes));
    Ok(SpawnedEdge {
        child: EdgeChild::new(child),
        job: None,
        to_browser: File::from(OwnedFd::from(host_writes)),
        from_browser: File::from(OwnedFd::from(host_reads)),
    })
}

#[cfg(test)]
#[path = "launcher_macos_tests.rs"]
mod tests;
