//! macOS 版「宿主一结束就带走辅助子进程」（保护清单 §89，对应 Windows 的宿主 Job，见
//! [`super::host_job`]）。
//!
//! macOS 没有 Job Object / `PR_SET_PDEATHSIG`：宿主崩溃、被强杀时 tokio 的 `kill_on_drop` 不执行，
//! 终端 shell、office worker、ffmpeg 这类子进程会被 launchd 收养、留在后台。这里的做法：
//!
//! - 第一次收编时用**宿主自己的可执行文件**带 [`CHILD_REAPER_ARG`] 起一个守望进程（`main.rs`
//!   在初始化任何东西之前分走，见 [`run_child_reaper`]），宿主持有它 stdin 管道的写端。
//! - 每收编一个子进程，往管道写一行 PID；守望进程用 kqueue `EVFILT_PROC NOTE_EXIT` 盯住它，
//!   子进程自己退出就从名单里删掉（不会因 PID 复用误杀无关进程）。
//! - 宿主不论怎么结束（正常退出、panic、abort、SIGKILL），内核都会关掉写端，守望进程读到 EOF
//!   （或盯着的宿主 PID 退出）后给名单里还活着的进程发 SIGTERM，最多等 2 秒再 SIGKILL，然后退出。
//!   子进程自立进程组（`process_group(0)` / `setsid`）时按组发信号，连孙进程一起结束。
//!
//! 只有 GUI 主程序在 `main` 里调了 [`enable_child_reaper`] 才会启用：单测、纯终端宿主等其它
//! 二进制不认这个参数，不能拿它们的可执行文件去起守望进程。任何一步失败都只记日志，子进程照常运行，
//! 行为回落到原来的「不收编」。

use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};

/// `main.rs` 认这个参数后直接进入 [`run_child_reaper`]。
pub const CHILD_REAPER_ARG: &str = "--stabledge-child-reaper";

/// 守望进程意外退出后最多重新拉起的次数，防止反复失败时每次收编都起进程。
const MAX_SPAWN_ATTEMPTS: u32 = 3;
/// 宿主结束后，SIGTERM 到 SIGKILL 之间最多等多久。
const TERM_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

static ENABLED: AtomicBool = AtomicBool::new(false);
static SPAWN_ATTEMPTS: AtomicU32 = AtomicU32::new(0);
/// 守望进程 stdin 的写端。静态变量不会被 drop：写端一直开到宿主进程结束，由内核关闭。
static REAPER_STDIN: OnceLock<Mutex<Option<std::process::ChildStdin>>> = OnceLock::new();

/// GUI 主程序启动时调用一次，之后的收编才会起守望进程。
pub fn enable_child_reaper() {
    ENABLED.store(true, Ordering::Relaxed);
}

/// 把一个刚 spawn 的子进程登记给守望进程。未启用、PID 不合法或守望进程不可用时什么也不做。
pub(crate) fn adopt(pid: Option<u32>, kind: &str) {
    let Some(pid) = pid.filter(|pid| *pid > 1) else {
        return;
    };
    if !ENABLED.load(Ordering::Relaxed) {
        return;
    }
    let slot = REAPER_STDIN.get_or_init(|| Mutex::new(None));
    let Ok(mut guard) = slot.lock() else {
        return;
    };
    if guard.is_none() {
        *guard = spawn_reaper();
    }
    let Some(stdin) = guard.as_mut() else {
        return;
    };
    // 写端是非阻塞的：守望进程卡住、管道写满时宁可漏登记这一个，也不阻塞宿主线程。
    // 一行不到 12 字节，远小于 PIPE_BUF（512），写管道是原子的：要么整行写入，要么 EAGAIN
    // 一个字节不写，不会出现半行拼出错误 PID 的情况。
    if let Err(error) = stdin.write_all(encode_registration(pid).as_bytes()) {
        tracing::warn!(kind, %error, "子进程未能登记给守望进程，宿主崩溃时可能残留");
        if error.kind() != std::io::ErrorKind::WouldBlock {
            // EPIPE 等：守望进程已不在，下次收编时重新拉起（有次数上限）。
            *guard = None;
        }
    }
}

fn encode_registration(pid: u32) -> String {
    format!("{pid}\n")
}

fn spawn_reaper() -> Option<std::process::ChildStdin> {
    use std::os::fd::AsRawFd;
    use std::os::unix::process::CommandExt;

    if SPAWN_ATTEMPTS.fetch_add(1, Ordering::Relaxed) >= MAX_SPAWN_ATTEMPTS {
        return None;
    }
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(error) => {
            tracing::warn!(%error, "找不到宿主可执行文件，无法启动子进程守望");
            return None;
        }
    };
    let mut command = std::process::Command::new(exe);
    // macOS 上是空操作，只为与仓库「后台子进程统一走 no_window」的约定一致（门禁 host-spawn-no-window）。
    super::no_window::apply_std(&mut command);
    command
        .arg(CHILD_REAPER_ARG)
        .arg(std::process::id().to_string())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        // 自立进程组：终端里 Ctrl+C 发给前台组的 SIGINT 不会顺带打到守望进程。
        .process_group(0);
    let scan_limit = fd_scan_limit();
    // SAFETY: 闭包只调用 async-signal-safe 的 fcntl，不分配内存、不加锁。此时 stdio 已经 dup2 到位，
    // 给 3 及以上的 fd 补 CLOEXEC：宿主里 C 库打开、没带 CLOEXEC 的管道写端不能漏进守望进程，
    // 否则其它靠管道 EOF 判断宿主退出的子进程会一直等不到 EOF。
    unsafe {
        command.pre_exec(move || {
            for fd in 3..scan_limit {
                let flags = libc::fcntl(fd, libc::F_GETFD);
                if flags >= 0 && flags & libc::FD_CLOEXEC == 0 {
                    libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
                }
            }
            Ok(())
        });
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            tracing::warn!(%error, "启动子进程守望失败，宿主崩溃时子进程可能残留");
            return None;
        }
    };
    let stdin = child.stdin.take()?;
    let fd = stdin.as_raw_fd();
    // SAFETY: fd 是刚拿到的、由 ChildStdin 持有的有效管道写端；F_GETFL / F_SETFL 只改状态标志。
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL);
        if flags >= 0 {
            libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
        }
    }
    // Child 句柄不需要：守望进程只会在宿主结束后才退出。
    drop(child);
    tracing::info!("子进程守望已启动（宿主结束时结束已登记的辅助进程）");
    Some(stdin)
}

/// 当前进程可能打开的最大 fd 编号 + 1（fork 之前算好，`pre_exec` 里只读这个数）。
fn fd_scan_limit() -> libc::c_int {
    const MAX_SCANNED_FD: libc::c_int = 65_536;
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: 输出指针指向本地结构体。
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return MAX_SCANNED_FD;
    }
    libc::c_int::try_from(limit.rlim_cur)
        .unwrap_or(MAX_SCANNED_FD)
        .clamp(3, MAX_SCANNED_FD)
}

/// 从累积的 stdin 字节里取出完整的行并解析成 PID；不完整的尾巴留在 `buffer` 里等下次。
fn drain_registrations(buffer: &mut Vec<u8>) -> Vec<i32> {
    let Some(last_newline) = buffer.iter().rposition(|byte| *byte == b'\n') else {
        return Vec::new();
    };
    let complete: Vec<u8> = buffer.drain(..=last_newline).collect();
    String::from_utf8_lossy(&complete)
        .lines()
        .filter_map(|line| line.trim().parse::<i32>().ok())
        .filter(|pid| *pid > 1)
        .collect()
}

/// 守望进程入口（`main.rs` 分发）。参数：宿主 PID。返回进程退出码。
pub fn run_child_reaper() -> i32 {
    // 用户在终端 Ctrl+C、`killall` 按进程名发 SIGTERM 时，守望进程要撑到宿主真正结束再收尾。
    // SAFETY: 只把这几个信号设为忽略，不注册处理函数。
    unsafe {
        for signal in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP, libc::SIGQUIT] {
            libc::signal(signal, libc::SIG_IGN);
        }
    }
    let host_pid = std::env::args()
        .nth(2)
        .and_then(|value| value.parse::<i32>().ok())
        .filter(|pid| *pid > 1);
    let Some(watcher) = Watcher::new() else {
        return 1;
    };
    // 双保险：读到 EOF 或宿主 PID 退出，任一发生就收尾。宿主已经不在（ESRCH）时立即收尾。
    let host_alive = host_pid.is_some_and(|pid| watcher.watch_exit(pid));
    if host_pid.is_some() && !host_alive {
        return 0;
    }
    if !watcher.watch_stdin() {
        return 1;
    }
    let mut tracked: std::collections::HashSet<i32> = std::collections::HashSet::new();
    let mut buffer: Vec<u8> = Vec::new();
    // kqueue 持续出错（不是偶发的 EINTR）时不能空转：连续失败太多次就放弃守望。
    let mut failures = 0u32;
    loop {
        let Some(event) = watcher.next(None) else {
            failures += 1;
            if failures > 100 {
                return 1;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
            continue;
        };
        failures = 0;
        match event.filter {
            libc::EVFILT_READ => {
                let mut chunk = [0u8; 4096];
                // SAFETY: 读入我们持有的栈缓冲区，长度为其大小。
                let read = unsafe { libc::read(0, chunk.as_mut_ptr().cast(), chunk.len()) };
                if read == 0 {
                    break; // 宿主已结束，写端关闭。
                }
                if read < 0 {
                    let error = std::io::Error::last_os_error();
                    if error.kind() == std::io::ErrorKind::Interrupted
                        || error.kind() == std::io::ErrorKind::WouldBlock
                    {
                        continue;
                    }
                    break;
                }
                buffer.extend_from_slice(&chunk[..read as usize]);
                for pid in drain_registrations(&mut buffer) {
                    if watcher.watch_exit(pid) {
                        tracked.insert(pid);
                    }
                }
            }
            libc::EVFILT_PROC => {
                let pid = event.ident as i32;
                if Some(pid) == host_pid {
                    break;
                }
                tracked.remove(&pid);
            }
            _ => {}
        }
    }
    terminate_all(&watcher, tracked);
    0
}

/// 先 SIGTERM，等它们自己退出（kqueue 收 NOTE_EXIT，不轮询 PID，避免复用误判），超时再 SIGKILL。
fn terminate_all(watcher: &Watcher, mut tracked: std::collections::HashSet<i32>) {
    if tracked.is_empty() {
        return;
    }
    for pid in &tracked {
        signal_tree(*pid, libc::SIGTERM);
    }
    let deadline = std::time::Instant::now() + TERM_GRACE;
    while !tracked.is_empty() {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            break;
        }
        let Some(event) = watcher.next(Some(remaining)) else {
            std::thread::sleep(std::time::Duration::from_millis(10));
            continue;
        };
        if event.filter == libc::EVFILT_PROC {
            tracked.remove(&(event.ident as i32));
        }
    }
    for pid in tracked {
        signal_tree(pid, libc::SIGKILL);
    }
}

/// 自立进程组（组号 == PID）时按组发信号，否则只发给它自己。绝不碰守望进程自己的组。
fn signal_tree(pid: i32, signal: libc::c_int) {
    if pid <= 1 {
        return;
    }
    // SAFETY: getpgid / getpgrp / kill 只读或发信号，不涉及内存。
    unsafe {
        let group = libc::getpgid(pid);
        if group == pid && group != libc::getpgrp() {
            libc::kill(-group, signal);
        } else {
            libc::kill(pid, signal);
        }
    }
}

struct Watcher {
    kq: libc::c_int,
}

impl Watcher {
    fn new() -> Option<Self> {
        // SAFETY: kqueue 无参数，失败返回 -1。
        let kq = unsafe { libc::kqueue() };
        (kq >= 0).then_some(Self { kq })
    }

    fn register(&self, ident: usize, filter: i16, flags: u16, fflags: u32) -> bool {
        let change = libc::kevent {
            ident,
            filter,
            flags: libc::EV_ADD | flags,
            fflags,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        // SAFETY: changelist 指向一个有效的 kevent，不取事件（eventlist 为空、nevents 为 0）。
        let rc = unsafe {
            libc::kevent(
                self.kq,
                &change,
                1,
                std::ptr::null_mut(),
                0,
                std::ptr::null(),
            )
        };
        rc >= 0
    }

    /// 盯某个 PID 的退出；进程已不在（ESRCH）返回 false。
    fn watch_exit(&self, pid: i32) -> bool {
        // 进程只会退出一次，事件送达后自动摘掉。
        self.register(
            pid as usize,
            libc::EVFILT_PROC,
            libc::EV_ONESHOT,
            libc::NOTE_EXIT,
        )
    }

    /// 盯 stdin 可读（水平触发，写端关闭时带 EV_EOF 报告，read 返回 0）。
    fn watch_stdin(&self) -> bool {
        self.register(0, libc::EVFILT_READ, 0, 0)
    }

    /// 等下一个事件；`timeout` 为 None 时一直等。超时、被信号打断返回 None。
    fn next(&self, timeout: Option<std::time::Duration>) -> Option<libc::kevent> {
        let mut event = libc::kevent {
            ident: 0,
            filter: 0,
            flags: 0,
            fflags: 0,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        let spec = timeout.map(|value| libc::timespec {
            tv_sec: value.as_secs() as libc::time_t,
            tv_nsec: value.subsec_nanos() as libc::c_long,
        });
        let spec_ptr = spec
            .as_ref()
            .map_or(std::ptr::null(), |value| value as *const libc::timespec);
        // SAFETY: eventlist 指向一个我们持有的 kevent，nevents 为 1；timeout 为 null 或指向本地值。
        let count = unsafe { libc::kevent(self.kq, std::ptr::null(), 0, &mut event, 1, spec_ptr) };
        if count <= 0 {
            return None;
        }
        if event.flags & libc::EV_ERROR != 0 {
            return None;
        }
        Some(event)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registrations_keep_incomplete_tail() {
        let mut buffer = b"123\n45".to_vec();
        assert_eq!(drain_registrations(&mut buffer), vec![123]);
        assert_eq!(buffer, b"45");
        buffer.extend_from_slice(b"6\n1\nabc\n789\n");
        // PID 1（launchd）与非法行被丢弃。
        assert_eq!(drain_registrations(&mut buffer), vec![456, 789]);
        assert!(buffer.is_empty());
    }

    #[test]
    fn encodes_one_line_per_pid() {
        assert_eq!(encode_registration(42), "42\n");
    }

    #[test]
    fn disabled_reaper_does_not_spawn() {
        // 单测二进制从不调用 enable_child_reaper，收编必须是空操作。
        adopt(Some(std::process::id()), "test");
        assert!(REAPER_STDIN.get().is_none());
    }
}
