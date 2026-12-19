//! Linux 上受管的浏览器进程，对外和 `child.rs`（Windows）是同一套接口。
//!
//! 进程由 [`super::launcher`] 拉起，自立进程组（组号等于它的进程号）。这里管三件事：
//!
//! - 退出感知：看门线程阻塞在 `waitid(WNOWAIT)` 上，只等、不回收；进程一退出（正常、崩溃、
//!   被杀）就回收它并把 `exited` 置位。CDP 客户端订阅它，挂起的请求不用等管道读到结尾就能报错。
//! - 结束：按进程组发 SIGKILL，和浏览器同组的进程（渲染、GPU、启动脚本起的辅助进程）一起带走。
//!   Windows 上这件事由 Job 做，所以这边没有单独的「进程树句柄」。自己另立会话的进程不在组里，
//!   带不走：Chromium 的崩溃上报进程就是先 `setsid` 再起的，它在没有客户端以后自己退出。
//! - 回收：只在本文件的锁里做，回收之前先把组里剩下的进程结束。进程还没被回收时，它的进程号
//!   和组号不会换人，这里发出去的信号不会发到别人头上；回收之后一个信号都不再发。

use std::io;
use std::os::unix::process::ExitStatusExt;
use std::process::{Child, ExitStatus};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::sync::watch;

const WATCHER_THREAD_NAME: &str = "edge-exit-watch";
/// 被信号结束的进程没有退出码，照 shell 的约定报「128 + 信号号」（被强杀的是 137）。
const SIGNAL_EXIT_BASE: i32 = 128;
/// 进程已经不在、却拿不到退出状态时报的码（它被本文件之外的代码回收了）。
const UNKNOWN_EXIT_CODE: u32 = u32::MAX;
/// `waitid` 没等到子进程时，结果里的进程号保持清零时的值。
const NO_CHILD_REPORTED: libc::pid_t = 0;
/// 看门线程用：一直等到进程退出。
const BLOCK_UNTIL_EXIT: libc::c_int = 0;
/// 查询用：没退出就立刻返回。
const RETURN_AT_ONCE: libc::c_int = libc::WNOHANG;

/// 一个受管的浏览器进程。Drop 时若仍在运行则按进程组结束它。
pub struct EdgeChild {
    managed: Arc<Mutex<Managed>>,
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
    /// 接管一个刚拉起的进程并启动退出看门线程。进程必须是自立进程组起的。
    pub fn new(child: Child) -> Self {
        let pid = child.id();
        let (exited_tx, exited) = watch::channel(false);
        let managed = Arc::new(Mutex::new(Managed {
            child,
            pid,
            exit_code: None,
            exited_tx,
        }));
        let watched = managed.clone();
        let spawned = std::thread::Builder::new()
            .name(WATCHER_THREAD_NAME.to_string())
            .spawn(move || {
                let _ = peek(pid, BLOCK_UNTIL_EXIT);
                // 回收和通知都在 `poll` 里：订阅方被叫醒时退出码已经能读到。
                let _ = lock(&watched).poll();
            });
        if let Err(error) = spawned {
            // 没有看门线程时退出只能靠管道读到结尾与 `is_running` 轮询发现（那时同样会回收、
            // 置位），功能不受影响。
            tracing::warn!(
                target: "stabledge::agent_browser",
                pid,
                %error,
                "spawn browser exit watcher failed"
            );
        }
        Self {
            managed,
            pid,
            exited,
        }
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// 订阅「进程已退出」信号。
    pub fn exit_signal(&self) -> watch::Receiver<bool> {
        self.exited.clone()
    }

    /// 已退出则返回退出码，仍在运行返回 `None`。
    pub fn try_exit_code(&self) -> Option<u32> {
        lock(&self.managed).poll()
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

    /// 结束整个进程组并在 `budget` 内等浏览器进程真正退出（幂等）。
    pub async fn kill(&self, budget: Duration) {
        if self.terminate().is_ok() {
            let _ = self.wait_exit(budget).await;
        }
    }

    fn terminate(&self) -> io::Result<()> {
        lock(&self.managed).terminate()
    }
}

impl Drop for EdgeChild {
    fn drop(&mut self) {
        // 不在这里等它退出：看门线程手里还有一份 `managed`，进程一退出它就回收。
        let _ = self.terminate();
    }
}

/// 进程本体和它的回收状态；所有会回收、会发信号的动作都在这把锁里。
struct Managed {
    child: Child,
    pid: u32,
    /// 回收之后才有值。有值就表示进程号已经还给系统，不能再按它发信号。
    exit_code: Option<u32>,
    exited_tx: watch::Sender<bool>,
}

impl Managed {
    /// 进程退出了就回收并记下退出码。回收之前先把组里剩下的进程结束：这时组长还占着进程号，
    /// 组号不会已经换人。
    ///
    /// 这一步不是多做一遍：浏览器自己退出（崩溃、用户关掉）时没有人调 `terminate`，组里剩下的
    /// 进程只在这里结束。它们手里有 4 号描述符，留着的话宿主读端读不到结尾。
    fn poll(&mut self) -> Option<u32> {
        if self.exit_code.is_some() {
            return self.exit_code;
        }
        match peek(self.pid, RETURN_AT_ONCE) {
            Exit::NotYet => return None,
            Exit::Pending => self.end_group_logged(),
            // 被别处回收了：进程号可能已经换人，不发信号，下面只把状态取回来。
            Exit::Unknown => {}
        }
        let code = match self.child.try_wait() {
            Ok(Some(status)) => exit_code_of(status),
            Ok(None) => return None,
            Err(_) => UNKNOWN_EXIT_CODE,
        };
        self.exit_code = Some(code);
        // 没有订阅方时发送会报错，不用管。
        let _ = self.exited_tx.send(true);
        self.exit_code
    }

    /// 结束整个组，再单独结束浏览器进程本身（万一它不是组长，按组那一步不会动手）。
    fn terminate(&mut self) -> io::Result<()> {
        if self.poll().is_some() {
            return Ok(());
        }
        let group = crate::process::host_job::kill_group_of_child(self.pid);
        let own = self.child.kill();
        group.and(own)
    }

    fn end_group_logged(&self) {
        if let Err(error) = crate::process::host_job::kill_group_of_child(self.pid) {
            tracing::warn!(
                target: "stabledge::agent_browser",
                pid = self.pid,
                %error,
                "end the browser's process group failed; its helpers may outlive it"
            );
        }
    }
}

/// 对一个子进程「看一眼」的结果。
enum Exit {
    /// 还在运行。
    NotYet,
    /// 已经退出，还没被回收。
    Pending,
    /// 查不到这个子进程（已被回收），或者查询本身失败。
    Unknown,
}

/// 看子进程退出没有，**不回收**。`wait_flag` 决定是一直等到它退出，还是立刻返回。
fn peek(pid: u32, wait_flag: libc::c_int) -> Exit {
    let options = libc::WEXITED | libc::WNOWAIT | wait_flag;
    loop {
        // SAFETY: 全零是这个结构体的合法取值；它只在本次循环里用，`waitid` 只往里写。
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        // SAFETY: `info` 是上面刚建的、可写的结构体，其余参数都是整数。
        let result = unsafe { libc::waitid(libc::P_PID, pid, &mut info, options) };
        if result == 0 {
            // SAFETY: `waitid` 成功返回；没等到子进程时这一项保持清零的值。
            let reported = unsafe { info.si_pid() };
            return if reported == NO_CHILD_REPORTED {
                Exit::NotYet
            } else {
                Exit::Pending
            };
        }
        if io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
            return Exit::Unknown;
        }
    }
}

fn exit_code_of(status: ExitStatus) -> u32 {
    status
        .code()
        .or_else(|| status.signal().map(|signal| SIGNAL_EXIT_BASE + signal))
        .and_then(|code| u32::try_from(code).ok())
        .unwrap_or(UNKNOWN_EXIT_CODE)
}

/// 这个退出码是不是「拿不到退出状态」时的占位值。给人看的说明里不该出现这个数。
pub fn is_unknown_exit_code(code: u32) -> bool {
    code == UNKNOWN_EXIT_CODE
}

fn lock(managed: &Mutex<Managed>) -> MutexGuard<'_, Managed> {
    managed.lock().unwrap_or_else(PoisonError::into_inner)
}
