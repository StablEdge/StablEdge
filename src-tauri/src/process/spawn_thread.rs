//! 专用 spawn 线程：依赖「父死信号」的子进程都从这条线程启动。
//!
//! Linux 的 `PR_SET_PDEATHSIG`（bubblewrap 的 `--die-with-parent` 也是它）认的「父」是
//! 执行 fork 的那条**线程**，不是整个进程：线程一退出，子进程就收到信号，哪怕宿主还
//! 活着。tokio 的阻塞线程池空闲约 10 秒就回收线程，从那里启动的子进程会被误杀。所以
//! 这类启动统一交给一条活到宿主结束的线程去做。
//!
//! 这里只执行 `spawn` 这一步。命令的参数、环境、管道、进程组、`pre_exec` 都由调用方
//! 在 `Command` 上配好，本模块不设父死信号、不改进程组。启动在这条线程上排队，
//! `pre_exec` 里不要做会卡住的事。
//!
//! Linux 上线程不可用时返回错误，绝不改成在当前线程启动：那样会悄悄失去「父死子亡」。
//! Windows、macOS 没有这个语义，直接在当前线程启动，行为和原来一样。
//!
//! 启动好的子进程在交到调用方手里之前由本模块代管：调用方不等了（超时、被取消），就把
//! 它结束，不留没人拿着的进程。只结束这一个直接子进程；命令自己另立了进程组的话，组里
//! 别的进程带不走（bubblewrap 带 `--die-with-parent` 时，它里面的进程会跟着它走）。

use std::io;

use tokio::process::{Child, Command};

/// 本设施自身的失败，包在 `io::Error` 里返回，调用方可向下转型区分；一律当作启动失败。
#[cfg(target_os = "linux")]
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub(crate) enum SpawnThreadError {
    /// 线程起不来，或者任务交不出去。
    #[error("dedicated spawn thread is unavailable")]
    Unavailable,
    /// 调用方不在 tokio 运行时里。不提前拦下的话，tokio 会在子进程已经起来之后才
    /// panic，留下一个没人管的进程。
    #[error("spawn requested outside a tokio runtime")]
    NoRuntime,
    /// 任务没有回话就没了（执行中 panic）。panic 不会重新抛给调用方，专用线程也不受影响。
    #[error("spawn job panicked on the dedicated spawn thread")]
    JobPanicked,
}

#[cfg(target_os = "linux")]
impl From<SpawnThreadError> for io::Error {
    fn from(error: SpawnThreadError) -> Self {
        io::Error::other(error)
    }
}

/// 在专用线程上启动已经配好的命令，阻塞到启动完成。调用方必须在 tokio 运行时里
/// （`tokio::task::spawn_blocking` 的线程算）。会堵住调用线程，异步函数里用 [`spawn_tokio`]。
// 目前只有 Linux 上长驻 Worker 的沙箱启动（`security::sandbox::linux_worker`）调用，别的平台上没有调用方。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn spawn_tokio_blocking(cmd: Command) -> io::Result<Child> {
    platform::spawn_blocking(cmd)
}

/// 同 [`spawn_tokio_blocking`]，等待期间不占住调用方所在的 tokio 线程。
// 目前只有 Linux 的沙箱执行层（`security::sandbox::linux`）调用，别的平台上没有调用方。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) async fn spawn_tokio(cmd: Command) -> io::Result<Child> {
    platform::spawn(cmd).await
}

#[cfg(not(target_os = "linux"))]
use inline as platform;
#[cfg(target_os = "linux")]
use linux as platform;

#[cfg(not(target_os = "linux"))]
mod inline {
    use std::io;

    use tokio::process::{Child, Command};

    pub(super) fn spawn_blocking(mut cmd: Command) -> io::Result<Child> {
        cmd.spawn()
    }

    pub(super) async fn spawn(mut cmd: Command) -> io::Result<Child> {
        cmd.spawn()
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::io;
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::sync::mpsc::{channel, Sender, SyncSender};
    use std::sync::{Mutex, PoisonError};
    use std::thread;

    use tokio::process::{Child, Command};
    use tokio::runtime::Handle;

    use super::SpawnThreadError;

    pub(super) const SPAWN_THREAD_NAME: &str = "host-spawn";

    pub(super) type Job = Box<dyn FnOnce() + Send>;

    pub(super) type Slot = Mutex<Option<Sender<Job>>>;

    /// 发送端留在静态变量里，线程的接收循环因此不会结束。
    static SPAWNER: Slot = Mutex::new(None);

    /// 结果在通道里等调用方来取的这段时间，由它拿着子进程：没被取走就被丢弃（接收端已经
    /// 没了，或者结果送到了但调用方没来取就被取消），就结束子进程。
    struct Unclaimed(Option<Child>);

    impl Unclaimed {
        fn claim(mut self) -> io::Result<Child> {
            // 构造时一定有；取不到只可能是本模块写错了，按启动失败报。
            self.0
                .take()
                .ok_or_else(|| SpawnThreadError::Unavailable.into())
        }
    }

    impl Drop for Unclaimed {
        fn drop(&mut self) {
            let Some(mut child) = self.0.take() else {
                return;
            };
            if let Err(error) = child.start_kill() {
                tracing::warn!(%error, "结束无人接收的子进程失败");
            }
        }
    }

    fn start_thread() -> Option<Sender<Job>> {
        let (jobs, inbox) = channel::<Job>();
        let started = thread::Builder::new()
            .name(SPAWN_THREAD_NAME.to_owned())
            .spawn(move || {
                for job in inbox {
                    // 这条线程一退出，经它启动的子进程全部会收到父死信号；任何任务的
                    // panic 都不能带走它。
                    if let Err(payload) = catch_unwind(AssertUnwindSafe(job)) {
                        tracing::error!("专用 spawn 线程上的任务 panic，线程继续运行");
                        // panic 带出来的值不析构：它析构时再 panic 会带走这条线程。
                        std::mem::forget(payload);
                    }
                }
            });
        match started {
            Ok(_) => Some(jobs),
            Err(error) => {
                tracing::error!(%error, "专用 spawn 线程起不来，依赖父死信号的子进程无法启动");
                None
            }
        }
    }

    /// 把任务交给专用线程。线程起不来时不缓存失败，下次调用再试。
    pub(super) fn submit(job: Job) -> Result<(), SpawnThreadError> {
        submit_via(&SPAWNER, job)
    }

    /// 线程万一没了（任务交不出去），这一次报不可用，同时把槽位清空，下一次调用重起一条。
    /// 它启动过的子进程这时已经全收到父死信号，救不回来；这样只是让之后的启动还能用。
    pub(super) fn submit_via(slot: &Slot, job: Job) -> Result<(), SpawnThreadError> {
        let mut slot = slot.lock().unwrap_or_else(PoisonError::into_inner);
        if slot.is_none() {
            *slot = start_thread();
        }
        let jobs = slot.as_ref().ok_or(SpawnThreadError::Unavailable)?;
        if jobs.send(job).is_err() {
            *slot = None;
            return Err(SpawnThreadError::Unavailable);
        }
        Ok(())
    }

    pub(super) fn spawn_blocking(cmd: Command) -> io::Result<Child> {
        let (reply, outcome): (SyncSender<io::Result<Unclaimed>>, _) =
            std::sync::mpsc::sync_channel(1);
        submit_spawn(cmd, move |spawned| {
            // 送不出去时结果被退回并当场丢弃，子进程随之结束。
            drop(reply.send(spawned));
        })?;
        outcome
            .recv()
            .map_err(|_| io::Error::from(SpawnThreadError::JobPanicked))?
            .and_then(Unclaimed::claim)
    }

    pub(super) async fn spawn(cmd: Command) -> io::Result<Child> {
        let (reply, outcome) = tokio::sync::oneshot::channel::<io::Result<Unclaimed>>();
        submit_spawn(cmd, move |spawned| {
            // 同上。送出去之后调用方没来取就被取消的，由通道丢弃结果时结束。
            drop(reply.send(spawned));
        })?;
        // 取到结果和取走子进程在同一次轮询里完成，中间没有可以被取消的等待点。
        outcome
            .await
            .map_err(|_| io::Error::from(SpawnThreadError::JobPanicked))?
            .and_then(Unclaimed::claim)
    }

    /// 在专用线程上执行 `cmd.spawn()`，结果交给 `reply`。
    fn submit_spawn(
        mut cmd: Command,
        reply: impl FnOnce(io::Result<Unclaimed>) + Send + 'static,
    ) -> Result<(), SpawnThreadError> {
        // tokio 的子进程要向运行时登记退出通知；专用线程是普通线程，得带着调用方的句柄进去。
        let runtime = Handle::try_current().map_err(|_| SpawnThreadError::NoRuntime)?;
        submit(Box::new(move || {
            let _context = runtime.enter();
            reply(cmd.spawn().map(|child| Unclaimed(Some(child))));
        }))
    }
}

#[cfg(all(test, target_os = "linux"))]
#[path = "spawn_thread_tests.rs"]
mod tests;

#[cfg(all(test, target_os = "linux"))]
#[path = "spawn_thread_slot_tests.rs"]
mod slot_tests;
