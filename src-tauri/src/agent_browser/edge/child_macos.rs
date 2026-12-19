//! macOS：我们亲手拉起的 Chromium 系浏览器进程（保护清单 §51，与 Windows 版 `child.rs` 接口一致）。
//!
//! domode 的 `child.rs` 基于 Windows 进程句柄；mac 上改用 pid + `waitid`/`waitpid`。
//!
//! 退出感知：看门线程用 `waitid(WNOWAIT)` 阻塞等进程退出但**不回收**，再在锁内 `waitpid` 回收并记下
//! 退出码。`kill` 也在同一把锁里先确认没回收过再发信号——僵尸进程回收之前 pid 不会被系统复用，
//! 所以不会误杀别的进程。

use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::watch;

/// 被信号结束时按 shell 惯例记 `128 + 信号号`，便于日志判读。
const SIGNAL_EXIT_BASE: u32 = 128;
const WATCHER_THREAD_NAME: &str = "edge-exit-watch";

struct ExitState {
    pid: libc::pid_t,
    /// 已回收时的退出码；`None` = 仍在运行（或已退出但还没回收）。
    code: Mutex<Option<u32>>,
    tx: watch::Sender<bool>,
}

impl ExitState {
    /// 非阻塞地尝试回收；已回收过直接返回记下的退出码。
    fn poll(&self) -> Option<u32> {
        let mut code = self.code.lock().unwrap_or_else(|e| e.into_inner());
        if code.is_some() {
            return *code;
        }
        let mut status: libc::c_int = 0;
        let reaped = unsafe { libc::waitpid(self.pid, &mut status, libc::WNOHANG) };
        if reaped == self.pid {
            *code = Some(decode_status(status));
            let _ = self.tx.send(true);
        } else if reaped < 0 && io::Error::last_os_error().raw_os_error() == Some(libc::ECHILD) {
            // 已被别处回收（不应发生）：按已退出处理，免得调用方永远等下去。
            *code = Some(SIGNAL_EXIT_BASE);
            let _ = self.tx.send(true);
        }
        *code
    }

    /// 仍在运行（未回收）时发信号；已回收则什么都不做。
    fn signal(&self, signal: libc::c_int) -> io::Result<()> {
        let code = self.code.lock().unwrap_or_else(|e| e.into_inner());
        if code.is_some() {
            return Ok(());
        }
        if unsafe { libc::kill(self.pid, signal) } == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ESRCH) {
            return Ok(());
        }
        Err(error)
    }
}

fn decode_status(status: libc::c_int) -> u32 {
    if libc::WIFEXITED(status) {
        libc::WEXITSTATUS(status) as u32
    } else if libc::WIFSIGNALED(status) {
        SIGNAL_EXIT_BASE + libc::WTERMSIG(status) as u32
    } else {
        SIGNAL_EXIT_BASE
    }
}

/// 阻塞到进程退出（不回收）；被信号打断时重试。
fn wait_exited_no_reap(pid: libc::pid_t) {
    loop {
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let rc = unsafe {
            libc::waitid(
                libc::P_PID,
                pid as libc::id_t,
                &mut info,
                libc::WEXITED | libc::WNOWAIT,
            )
        };
        if rc == 0 || io::Error::last_os_error().raw_os_error() != Some(libc::EINTR) {
            return;
        }
    }
}

/// 一个受管浏览器进程。Drop 时若仍在运行则终止它（等价于 `kill_on_drop`）。
pub struct EdgeChild {
    state: Arc<ExitState>,
    exited: watch::Receiver<bool>,
}

impl std::fmt::Debug for EdgeChild {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EdgeChild")
            .field("pid", &self.state.pid)
            .field("exited", &*self.exited.borrow())
            .finish()
    }
}

impl EdgeChild {
    /// 接管 `std::process::Child`（只取 pid；回收由本类型负责）并启动退出看门线程。
    pub fn new(child: std::process::Child) -> Self {
        let pid = child.id() as libc::pid_t;
        // `Child` 的 Drop 不会 wait / kill，丢掉它只是放弃 std 侧的句柄；stdio 已经全部重定向。
        drop(child);
        let (tx, exited) = watch::channel(false);
        let state = Arc::new(ExitState {
            pid,
            code: Mutex::new(None),
            tx,
        });
        let watched = state.clone();
        let spawned = std::thread::Builder::new()
            .name(WATCHER_THREAD_NAME.to_string())
            .spawn(move || {
                wait_exited_no_reap(watched.pid);
                watched.poll();
            });
        if let Err(error) = spawned {
            // 没有看门线程时退出只能靠管道 EOF 与 `is_running` 轮询发现，功能不受影响。
            tracing::warn!(
                target: "stabledge::agent_browser",
                pid,
                %error,
                "spawn Edge exit watcher failed"
            );
        }
        Self { state, exited }
    }

    pub fn pid(&self) -> u32 {
        self.state.pid as u32
    }

    /// 订阅「进程已退出」信号。
    pub fn exit_signal(&self) -> watch::Receiver<bool> {
        self.exited.clone()
    }

    /// 已退出则返回退出码，仍在运行返回 `None`。
    pub fn try_exit_code(&self) -> Option<u32> {
        self.state.poll()
    }

    pub fn is_running(&self) -> bool {
        self.try_exit_code().is_none()
    }

    /// 在 `budget` 内等进程退出，返回退出码；超时返回 `None`。
    pub async fn wait_exit(&self, budget: Duration) -> Option<u32> {
        let mut exited = self.exit_signal();
        let _ = tokio::time::timeout(budget, exited.wait_for(|done| *done)).await;
        self.try_exit_code()
    }

    /// 终止进程并在 `budget` 内等它真正退出（幂等）。
    pub async fn kill(&self, budget: Duration) {
        if self.terminate().is_ok() {
            let _ = self.wait_exit(budget).await;
        }
    }

    fn terminate(&self) -> io::Result<()> {
        if !self.is_running() {
            return Ok(());
        }
        self.state.signal(libc::SIGKILL)
    }
}

impl Drop for EdgeChild {
    fn drop(&mut self) {
        let _ = self.terminate();
    }
}
