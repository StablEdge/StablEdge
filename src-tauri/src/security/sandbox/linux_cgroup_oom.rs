//! 认「这一组进程是不是被整组内存上限结束的」：读 cgroup 的 `memory.events`。
//!
//! 读的是每次调用自己那层 slice 的文件（`linux_cgroup_slice.rs`），不是 scope 自己的：scope 的目录跟着
//! 最后一个进程一起没，有的系统上删得比读还快（Debian 13 实测 40 次里漏 1 次）；slice 要到宿主去收才没，
//! 所以进程退出以后再读一遍一定读得到，结论以那一遍为准（六个系统各 40 次超限实测全读到）。
//!
//! # 怎么算超限
//!
//! `oom` 和 `oom_kill` **都不是 0** 才算。`oom_kill` 是「这一组里有进程被内存不足处理杀掉」，整台机器内存
//! 耗尽、内核挑中这一组里的进程时它也涨；`oom` 才是「这一组自己碰到上限」。只看前一个会把「被系统挑中」
//! 报成「脚本超出内存上限」。这一条凭的是内核文档对两个计数的说明，整机内存耗尽的情形没有造出来试过。
//! 只看是不是 0，不看是几：有的系统只杀超限的那一个进程（记 1），有的整组一起杀（每个进程记一次）。
//! 退出码不能拿来判断：只杀一个的系统上主进程可能照常退出 0。
//!
//! 读不到、少了哪一个计数、写法认不出，一律是「不知道」（[`over_limit_now`] 给 `None`）：不算超限（宁可不报，
//! 不能误报），也不算没超限——退出后那一遍「不知道」时怎么交结果在 `linux_cgroup_run.rs`，都要记一行带
//! [`EVENTS_UNREADABLE`] 的日志，不能不出声地当成没超限。
//!
//! # 运行期间盯着（[`Watch`]）
//!
//! 只为早点收场：只杀一个进程的系统上（Ubuntu 22.04），子进程被杀以后主进程可能一直跑到超时。盯到了就
//! 告诉调用方，由它结束整组。结论不靠它，所以文件一直没出现、挂不上通知都不算故障，记一行日志就算了。
//! 等的是文件句柄上的「有变化」（`EPOLLPRI`），另带一个定时的拍子兜底；跑在 tokio 的任务里，不占线程，
//! 丢弃 [`Watch`] 时任务当场取消。

use std::fs::File;
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use tokio::io::unix::AsyncFd;
use tokio::io::Interest;
use tokio::runtime::Handle;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

pub(super) const EVENTS_FILE: &str = "memory.events";
const KEY_OOM: &str = "oom";
const KEY_OOM_KILL: &str = "oom_kill";
/// 文件比这个大就不认。正常是六七行、不到一百字节。
const EVENTS_MAX_BYTES: usize = 4096;
/// 起进程到 slice 的目录出现要等的时间：实测 5～43 毫秒。每隔这么久看一次。
const APPEAR_POLL: Duration = Duration::from_millis(2);
/// 等这么久文件还没出现就不盯了（多半是 `systemd-run` 自己没起来）。
const APPEAR_TIMEOUT: Duration = Duration::from_secs(2);
/// 兜底的拍子：通知没来也每隔这么久读一遍。实测只挂这一种通知时 240 次超限里 238 次是通知叫醒的，2 次靠它。
const TICK: Duration = Duration::from_secs(1);

/// 读不出结论时记进日志的码（只进日志，不是协议错误码）。
pub(super) const EVENTS_UNREADABLE: &str = "CGROUP_EVENTS_UNREADABLE";

/// `memory.events` 里要看的两个计数。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Events {
    oom: u64,
    oom_kill: u64,
}

impl Events {
    /// 每行 `名字 数`。两个计数都要有；有一个没有或者不是数就是 `None`。
    pub(super) fn parse(text: &str) -> Option<Self> {
        let count = |wanted: &str| -> Option<u64> {
            let (_, value) = text
                .lines()
                .filter_map(|line| line.split_once(' '))
                .find(|(name, _)| *name == wanted)?;
            value.trim().parse().ok()
        };
        Some(Self {
            oom: count(KEY_OOM)?,
            oom_kill: count(KEY_OOM_KILL)?,
        })
    }

    /// 这一组自己碰到了上限，并且有进程因此被杀。
    pub(super) fn over_limit(self) -> bool {
        self.oom > 0 && self.oom_kill > 0
    }

    /// 从头读一遍打开着的文件。
    fn read(file: &File) -> Option<Self> {
        let mut buffer = [0_u8; EVENTS_MAX_BYTES];
        let length = file.read_at(&mut buffer, 0).ok()?;
        if length == buffer.len() {
            return None;
        }
        Self::parse(std::str::from_utf8(&buffer[..length]).ok()?)
    }
}

/// 现在读一遍 `directory` 下的 `memory.events`：超限了没有。目录或文件不在、读不懂是 `None`（不知道）。
pub(super) fn over_limit_now(directory: &Path) -> Option<bool> {
    let file = File::open(directory.join(EVENTS_FILE)).ok()?;
    Events::read(&file).map(Events::over_limit)
}

/// 运行期间盯着一个 cgroup 目录的 `memory.events`。丢弃时停。
#[derive(Debug)]
pub(super) struct Watch {
    /// 盯着的任务报信的那一头；收到过或者对面没了以后是 `None`。
    report: Option<oneshot::Receiver<()>>,
    seen: bool,
    task: JoinHandle<()>,
}

impl Watch {
    /// 在 `runtime` 上起盯着的任务。目录这时可以还不在。
    pub(super) fn start(runtime: &Handle, directory: PathBuf) -> Self {
        let (sender, report) = oneshot::channel();
        let task = runtime.spawn(async move {
            if watch(&directory.join(EVENTS_FILE)).await {
                // 对面不等了（调用已经结束）也无妨。
                let _ = sender.send(());
            }
        });
        Self {
            report: Some(report),
            seen: false,
            task,
        }
    }

    /// 盯到超限时返回（盯到过以后再调立刻返回）；没盯上、或者一直没超限就一直不返回。中途被取消不丢消息。
    pub(super) async fn over_limit(&mut self) {
        if let (false, Some(report)) = (self.seen, self.report.as_mut()) {
            self.seen = report.await.is_ok();
            self.report = None;
        }
        if !self.seen {
            // 盯着的任务自己结束了（没盯上）：这条路不会再有消息。
            std::future::pending::<()>().await;
        }
    }

    /// 到现在为止盯到过超限没有（包括已经报来、还没人等的那一次）。
    pub(super) fn seen_over_limit(&mut self) -> bool {
        if let Some(report) = self.report.as_mut() {
            self.seen |= report.try_recv().is_ok();
        }
        self.seen
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// 盯到超限返回 `true`；没盯上返回 `false`。没超限就一直等，由调用方取消。
async fn watch(events: &Path) -> bool {
    let Some(file) = opened_when_there(events).await else {
        // 一次性调用的结论看退出后那一遍；长驻 Worker 只有这一条路，所以要出声。
        tracing::warn!(
            code = EVENTS_UNREADABLE,
            "整组内存上限：计数文件一直没出现，运行期间盯不了"
        );
        return false;
    };
    // 挂不上时把文件拿回来，改成只靠拍子去读。
    let waiter = AsyncFd::try_with_interest(file, Interest::PRIORITY).map_err(|error| {
        tracing::warn!("整组内存上限：挂不上计数文件的变化通知，改成定时去读");
        error.into_parts().0
    });
    loop {
        let file = match &waiter {
            Ok(waiter) => waiter.get_ref(),
            Err(file) => file,
        };
        if Events::read(file).is_some_and(Events::over_limit) {
            return true;
        }
        match &waiter {
            Ok(waiter) => {
                match tokio::time::timeout(TICK, waiter.ready(Interest::PRIORITY)).await {
                    Ok(Ok(mut guard)) => guard.clear_ready(),
                    // 等通知这一步自己出错：别空转，照拍子来。
                    Ok(Err(_)) => tokio::time::sleep(TICK).await,
                    Err(_) => {}
                }
            }
            Err(_) => tokio::time::sleep(TICK).await,
        }
    }
}

/// 等文件出现并打开它；等过了 [`APPEAR_TIMEOUT`] 是 `None`。
async fn opened_when_there(events: &Path) -> Option<File> {
    let started = Instant::now();
    loop {
        if let Ok(file) = File::open(events) {
            return Some(file);
        }
        if started.elapsed() >= APPEAR_TIMEOUT {
            return None;
        }
        tokio::time::sleep(APPEAR_POLL).await;
    }
}

#[cfg(test)]
#[path = "linux_cgroup_oom_tests.rs"]
mod tests;
