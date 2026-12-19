//! 等一个常驻子进程**自己退出**并回收它；Linux 上回收之前先把它领的进程组里剩下的进程结束。
//!
//! 为什么要抢在回收之前：自立进程组的子进程退出以后、被回收之前，它的进程号（也就是组号）还占着，
//! 这时按组发信号不会发到别人头上；一被回收，号就可能换人，不能再按号发信号。tokio 的 `Child::wait`
//! 一等到就回收，所以 Linux 上先用 `waitid(WNOWAIT)` 等到它退出（只等、不回收），按组结束，然后才交给
//! tokio 回收。`agent_browser/edge/child_linux.rs` 是同一种做法。
//!
//! 等的那一步是阻塞的，放在一条自己的线程上，不占运行时的阻塞线程池（那个池在运行时关闭时要等里面的
//! 任务跑完）。调用方中途不等了（比如改成强杀）不用通知这条线程：子进程一结束它就返回，结果没人收，
//! 线程自己结束。确认不了「已退出、还没回收」时不发信号，只照常等，和别的平台一样。
//!
//! 不阻塞的那一版（[`try_wait_adopted`]）给轮询健康状态的调用方用：同样先不回收地看一眼（带
//! `WNOHANG`，立刻返回，不起线程），还在跑就直接答「没退出」，不去碰 tokio；退了才按组结束、再回收。

use std::process::ExitStatus;

use tokio::process::Child;

/// 等一个经 [`super::spawn_adopted`] / [`super::spawn_watched`] 启动的子进程自己退出，并回收它。
///
/// Linux 上它退出以后先把组里它再起的进程结束，再回收它，不然那些进程会一直留到宿主退出、由看门进程
/// 带走。它不是组长时不动手。其他平台和 `Child::wait` 一样。
pub(crate) async fn wait_adopted(child: &mut Child) -> std::io::Result<ExitStatus> {
    #[cfg(target_os = "linux")]
    clear_group_once_exited(child.id()).await;
    child.wait().await
}

/// [`wait_adopted`] 的不阻塞版：子进程已经自己退出就回收它并返回退出状态，还在跑返回 `None`。
///
/// Linux 上它退出了的话先把组里它再起的进程结束，再回收它；还在跑时不回收、不发信号。只做一次系统调用、
/// 不等，拿着锁调也行。其他平台和 `Child::try_wait` 一样。
pub(crate) fn try_wait_adopted(child: &mut Child) -> std::io::Result<Option<ExitStatus>> {
    #[cfg(target_os = "linux")]
    {
        if !clear_group_if_exited(child.id()) {
            return Ok(None);
        }
    }
    child.try_wait()
}

/// 不回收地等到 `pid` 退出，然后把它领的进程组结束。`None`：子进程已经被回收过，什么都不做。
#[cfg(target_os = "linux")]
async fn clear_group_once_exited(pid: Option<u32>) {
    let Some(pid) = pid else {
        return;
    };
    if exit_peek::exited_unreaped(pid).await {
        clear_group_of_exited(pid);
    }
}

/// 不等，现在看一眼 `pid` 退没退：退了（还没回收）就把它领的进程组结束。
///
/// 返回 `false` 只表示「确认它还在跑」，调用方这时不该回收它；其余情形（已退出并清完、确认不了、
/// 已经被回收过）都返回 `true`，交给 `Child::try_wait` 照常处理。
#[cfg(target_os = "linux")]
fn clear_group_if_exited(pid: Option<u32>) -> bool {
    let Some(pid) = pid else {
        return true;
    };
    match exit_peek::peek_now(pid) {
        exit_peek::Peek::Running => false,
        exit_peek::Peek::ExitedUnreaped => {
            clear_group_of_exited(pid);
            true
        }
        exit_peek::Peek::Unknown => true,
    }
}

/// 调用方已确认 `pid` 退出、还没回收：号没有换人，可以按组结束。
#[cfg(target_os = "linux")]
fn clear_group_of_exited(pid: u32) {
    if let Err(error) = super::kill_group_of_child(pid) {
        tracing::warn!(%error, "子进程自己退出后按组清理失败，它再起的进程可能留到宿主退出");
    }
}

#[cfg(target_os = "linux")]
mod exit_peek {
    use std::io;

    use tokio::sync::oneshot;

    const THREAD_NAME: &str = "child-exit-peek";
    /// `waitid` 的选项：等「已退出」这一种变化，等到了不回收。
    const EXITED_KEEP_UNREAPED: libc::c_int = libc::WEXITED | libc::WNOWAIT;
    /// 同上，但不等：它还没退出也立刻返回。
    const EXITED_KEEP_UNREAPED_NOW: libc::c_int = EXITED_KEEP_UNREAPED | libc::WNOHANG;
    const WAITID_OK: libc::c_int = 0;
    /// 带 `WNOHANG` 时它还没退出，`waitid` 也返回成功，只是不填进程号（调用前已清零）。
    const NO_CHILD_REPORTED: libc::pid_t = 0;

    /// 不回收地看一眼的结果。
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(super) enum Peek {
        /// 已退出、还没被回收：号没有换人。
        ExitedUnreaped,
        /// 还在跑（只有不等的那种看法会得到）。
        Running,
        /// 确认不了（它不是本进程的子进程、已经被别处回收等），调用方这时不能按号发信号。
        Unknown,
    }

    /// 等 `pid` 这个子进程退出，**不回收**它。
    ///
    /// 返回 `true`：它已退出、还没被回收。返回 `false`：确认不了（线程起不来、它不是本进程的子进程、
    /// 已经被别处回收），调用方这时不能按号发信号。
    pub(super) async fn exited_unreaped(pid: u32) -> bool {
        let (done_tx, done_rx) = oneshot::channel();
        let spawned = std::thread::Builder::new()
            .name(THREAD_NAME.to_owned())
            .spawn(move || {
                // 调用方不等了的话接收端已经不在，发送会报错，不用管。
                let _ = done_tx.send(peek(pid, EXITED_KEEP_UNREAPED) == Peek::ExitedUnreaped);
            });
        if let Err(error) = spawned {
            tracing::warn!(%error, pid, "起不了等子进程退出的线程，这次不清它同组的进程");
            return false;
        }
        done_rx.await.unwrap_or(false)
    }

    /// 不等，现在看一眼 `pid` 这个子进程退没退，**不回收**它。立刻返回，不起线程。
    pub(super) fn peek_now(pid: u32) -> Peek {
        peek(pid, EXITED_KEEP_UNREAPED_NOW)
    }

    /// `options` 带不带 `WNOHANG` 决定等不等；被信号打断就重来。
    fn peek(pid: u32, options: libc::c_int) -> Peek {
        loop {
            // SAFETY: 全零是这个结构体的合法取值；它只在本次循环里用，`waitid` 只往里写。
            let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
            // SAFETY: `info` 是上面刚建的、可写的结构体，其余参数都是整数。
            let result = unsafe { libc::waitid(libc::P_PID, pid, &mut info, options) };
            if result == WAITID_OK {
                // SAFETY: `waitid` 成功返回，`info` 是它填过（或保持清零）的子进程状态变化信息，
                // 读进程号这一项合法。
                let reported = unsafe { info.si_pid() };
                if reported == NO_CHILD_REPORTED {
                    return Peek::Running;
                }
                return Peek::ExitedUnreaped;
            }
            if io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                return Peek::Unknown;
            }
        }
    }
}
