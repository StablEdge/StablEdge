//! 我们亲手 `CreateProcessW` 出来的 Edge 浏览器进程句柄。
//!
//! 不用 `tokio::process::Child`：管道模式要往 `STARTUPINFO` 里塞额外的 CRT 句柄块并用句柄
//! 白名单限制继承，std / tokio 的 `Command` 都做不到（见 [`super::launcher`]）。
//!
//! 退出感知：每个进程配一个看门线程阻塞在 `WaitForSingleObject` 上，进程一退出（正常、崩溃、
//! 被杀）就把 `exited` 置位。CDP 客户端订阅它，所以即使管道某一端被意外继承进别的进程、
//! 迟迟等不到 EOF，挂起的请求也会在进程退出的同一时刻全部报错。

use std::io;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    GetExitCodeProcess, TerminateProcess, WaitForSingleObject, INFINITE,
};

/// `TerminateProcess` 给出的退出码；与 Chromium 自己的退出码区分开，便于日志判读。
const KILLED_EXIT_CODE: u32 = 1;
/// 零超时等待：只探测、不阻塞。
const POLL_NOW_MS: u32 = 0;
const WATCHER_THREAD_NAME: &str = "edge-exit-watch";

/// 一个受管 Edge 进程。Drop 时若仍在运行则终止它（等价于 `kill_on_drop`）。
pub struct EdgeChild {
    process: Arc<OwnedHandle>,
    pid: u32,
    exited: watch::Receiver<bool>,
}

impl std::fmt::Debug for EdgeChild {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EdgeChild")
            .field("pid", &self.pid)
            .field("exited", &*self.exited.borrow())
            .finish()
    }
}

impl EdgeChild {
    /// 接管进程句柄并启动退出看门线程。
    pub fn new(process: OwnedHandle, pid: u32) -> Self {
        let process = Arc::new(process);
        let (tx, exited) = watch::channel(false);
        let watched = process.clone();
        let spawned = std::thread::Builder::new()
            .name(WATCHER_THREAD_NAME.to_string())
            .spawn(move || {
                unsafe {
                    WaitForSingleObject(raw(&watched), INFINITE);
                }
                let _ = tx.send(true);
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
        Self {
            process,
            pid,
            exited,
        }
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// 原始进程句柄（Job Object 收编、隐藏窗口等需要）。
    pub fn raw_handle(&self) -> HANDLE {
        raw(&self.process)
    }

    /// 订阅「进程已退出」信号。
    pub fn exit_signal(&self) -> watch::Receiver<bool> {
        self.exited.clone()
    }

    /// 已退出则返回退出码，仍在运行返回 `None`。
    pub fn try_exit_code(&self) -> Option<u32> {
        let handle = self.raw_handle();
        if unsafe { WaitForSingleObject(handle, POLL_NOW_MS) } != WAIT_OBJECT_0 {
            return None;
        }
        let mut code = 0u32;
        unsafe { GetExitCodeProcess(handle, &mut code) }.ok()?;
        Some(code)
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
        unsafe { TerminateProcess(self.raw_handle(), KILLED_EXIT_CODE) }.map_err(io::Error::other)
    }
}

impl Drop for EdgeChild {
    fn drop(&mut self) {
        let _ = self.terminate();
    }
}

fn raw(handle: &OwnedHandle) -> HANDLE {
    HANDLE(handle.as_raw_handle())
}
