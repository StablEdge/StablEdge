//! Linux：`SandboxedChild` 手里的启动器进程，外加一件事：头一次看到它已经退出时，把退出码交给沙箱
//! 那一层（退出码是启动器自身失败的那个时，下次启动前重新探测；见
//! `security/sandbox/linux_worker_exit.rs`）。
//!
//! `process.rs` 里查退出、结束的两段代码和 macOS 共用，写的是 `controller.child.try_wait()`、
//! `start_kill()`、`wait()`。这里的三个方法和 `tokio::process::Child` 的同名同用法，那两段代码在
//! Linux 上落到这里，`process.rs` 不用为 Linux 另写一支。
//!
//! 被宿主结束的 Worker 是被信号结束的，没有退出码，交上去的是 `None`，沙箱那一层不理会。

use std::io;
use std::process::ExitStatus;

use tokio::process::Child;

/// 收退出码的一方。正式代码里是 `linux_worker::worker_exited`，测试里换成记账的。
pub(super) type ExitSink = fn(Option<i32>);

pub(crate) struct WatchedChild {
    inner: Child,
    on_exit: ExitSink,
    /// 退出码交过了没有。只交一次：进程退出以后每次问到的都是同一个结果。
    reported: bool,
}

impl WatchedChild {
    pub(super) fn new(inner: Child, on_exit: ExitSink) -> Self {
        Self {
            inner,
            on_exit,
            reported: false,
        }
    }

    /// 非阻塞地看退没退出。头一次看到已经退出时把退出码交出去。
    pub(crate) fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        let Some(status) = self.inner.try_wait()? else {
            return Ok(None);
        };
        if !self.reported {
            self.reported = true;
            (self.on_exit)(status.code());
        }
        Ok(Some(status))
    }

    pub(crate) fn start_kill(&mut self) -> io::Result<()> {
        self.inner.start_kill()
    }

    pub(crate) async fn wait(&mut self) -> io::Result<ExitStatus> {
        self.inner.wait().await
    }
}

#[cfg(test)]
#[path = "linux_watched_child_tests.rs"]
mod tests;
