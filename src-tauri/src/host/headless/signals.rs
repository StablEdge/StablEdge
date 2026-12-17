//! 纯终端宿主什么时候退出：它从不自己退，只在下面几种情况下体面退出（先落退出原因，再跑
//! `host::shutdown::run_exit_cleanup`）：
//!
//! - 桥上的 `host.shutdown`（`stabledge-tui --stop-host`），经进程内总线送到这里；
//! - Ctrl+C / Ctrl+Break；
//! - Windows 控制台事件：关控制台窗口、注销、关机（`SetConsoleCtrlHandler`）。这三种事件里
//!   处理函数一返回系统就结束进程，所以处理函数要等到清理做完（最多 [`CONSOLE_CLEANUP_WAIT`]）
//!   才返回。注意：进程加载了 user32 / gdi32 时系统不再给控制台程序发注销与关机事件，这两种
//!   要靠宿主 Job 与下次启动的会话判定兜底。
//!
//! 只认第一个原因，之后的忽略。Linux 的 SIGTERM / SIGHUP 不在这一步（见报告「Linux 待补」）。

use std::sync::{Condvar, Mutex, MutexGuard};

use tokio::sync::Notify;

use super::super::constants::{HOST_LOG_TARGET, HOST_SHUTDOWN_REQUESTED};
use super::super::events::HostRecvError;
use crate::crash::ExitReason;

/// Windows 关控制台 / 注销 / 关机时最多等清理多久才放系统结束进程（系统给的上限约 5 秒）。
#[cfg(windows)]
const CONSOLE_CLEANUP_WAIT: std::time::Duration = std::time::Duration::from_millis(4500);

/// 为什么退出。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShutdownCause {
    /// 桥上的 `host.shutdown`。
    Requested,
    /// Ctrl+C / Ctrl+Break。
    Interrupted,
    /// 控制台窗口被关。只有 Windows 控制台事件产生（下同），别的系统上只在测试里出现。
    #[cfg_attr(not(windows), allow(dead_code))]
    ConsoleClosed,
    /// 用户注销。
    #[cfg_attr(not(windows), allow(dead_code))]
    Logoff,
    /// 系统关机。
    #[cfg_attr(not(windows), allow(dead_code))]
    SystemShutdown,
}

impl ShutdownCause {
    /// 记进会话结束记录的原因：用户主动的算 `UserExit`，注销 / 关机算 `Normal`。
    pub fn exit_reason(self) -> ExitReason {
        match self {
            Self::Requested | Self::Interrupted | Self::ConsoleClosed => ExitReason::UserExit,
            Self::Logoff | Self::SystemShutdown => ExitReason::Normal,
        }
    }
}

static CAUSE: Mutex<Option<ShutdownCause>> = Mutex::new(None);
static RAISED: Notify = Notify::const_new();
static CLEANED: Mutex<bool> = Mutex::new(false);
static CLEANED_SIGNAL: Condvar = Condvar::new();

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 记下退出原因并唤醒 [`wait`]；只认第一个。
pub fn raise(cause: ShutdownCause) {
    {
        let mut slot = lock(&CAUSE);
        if slot.is_some() {
            return;
        }
        *slot = Some(cause);
    }
    tracing::info!(target: HOST_LOG_TARGET, ?cause, "terminal host shutting down");
    RAISED.notify_one();
}

/// 等到有退出原因。
pub async fn wait() -> ShutdownCause {
    loop {
        if let Some(cause) = *lock(&CAUSE) {
            return cause;
        }
        RAISED.notified().await;
    }
}

/// 清理做完：放行还在等的控制台事件处理函数。
pub fn mark_cleaned() {
    *lock(&CLEANED) = true;
    CLEANED_SIGNAL.notify_all();
}

/// 装好全部退出来源。须在桥起来之前调（`host.shutdown` 的订阅要先在）。
pub fn install() {
    watch_bridge_requests();
    #[cfg(windows)]
    console::install();
    #[cfg(not(windows))]
    crate::runtime::spawn_background(async {
        if tokio::signal::ctrl_c().await.is_ok() {
            raise(ShutdownCause::Interrupted);
        }
    });
}

fn watch_bridge_requests() {
    let mut requests = crate::host::subscribe(HOST_SHUTDOWN_REQUESTED);
    crate::runtime::spawn_background(async move {
        loop {
            match requests.recv().await {
                Ok(_) => {
                    raise(ShutdownCause::Requested);
                    return;
                }
                Err(HostRecvError::Lagged { .. }) => {}
                Err(HostRecvError::Closed) => return,
            }
        }
    });
}

#[cfg(windows)]
mod console {
    use super::{lock, raise, ShutdownCause, CLEANED, CLEANED_SIGNAL, CONSOLE_CLEANUP_WAIT};
    use windows_sys::Win32::System::Console::{
        SetConsoleCtrlHandler, CTRL_BREAK_EVENT, CTRL_CLOSE_EVENT, CTRL_C_EVENT, CTRL_LOGOFF_EVENT,
        CTRL_SHUTDOWN_EVENT,
    };

    pub(super) fn install() {
        // SAFETY: 传的是本模块里签名匹配的 `extern "system"` 函数，进程生命周期内一直有效；
        // 失败只返回 0（没有控制台时也能装），这里只记日志。
        let added = unsafe { SetConsoleCtrlHandler(Some(handler), 1) };
        if added == 0 {
            tracing::warn!(target: super::HOST_LOG_TARGET, "console control handler not installed");
        }
    }

    /// 控制台事件处理函数：系统在单独的线程里调它。
    unsafe extern "system" fn handler(ctrl_type: u32) -> i32 {
        let cause = match ctrl_type {
            CTRL_C_EVENT | CTRL_BREAK_EVENT => ShutdownCause::Interrupted,
            CTRL_CLOSE_EVENT => ShutdownCause::ConsoleClosed,
            CTRL_LOGOFF_EVENT => ShutdownCause::Logoff,
            CTRL_SHUTDOWN_EVENT => ShutdownCause::SystemShutdown,
            _ => return 0,
        };
        raise(cause);
        if cause != ShutdownCause::Interrupted {
            // 这三种事件处理函数一返回进程就被结束：等清理做完再返回。
            let cleaned = lock(&CLEANED);
            let _ = CLEANED_SIGNAL.wait_timeout_while(cleaned, CONSOLE_CLEANUP_WAIT, |done| !*done);
        }
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_initiated_causes_count_as_user_exit() {
        for cause in [
            ShutdownCause::Requested,
            ShutdownCause::Interrupted,
            ShutdownCause::ConsoleClosed,
        ] {
            assert_eq!(cause.exit_reason(), ExitReason::UserExit);
        }
        for cause in [ShutdownCause::Logoff, ShutdownCause::SystemShutdown] {
            assert_eq!(cause.exit_reason(), ExitReason::Normal);
        }
    }
}
