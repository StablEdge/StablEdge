//! 带着整组上限的一次调用（或一个长驻 Worker）从起到收：运行期间盯着整组内存超没超限，结束以后再读
//! 一遍、收掉这次用的 slice。
//!
//! # 一次性调用（[`GroupRun`]、[`supervise`]）
//!
//! | 怎么结束的 | 交回什么 |
//! |---|---|
//! | 自己退出，整组没超限 | 退出码，调用方照常交输出 |
//! | 到时限 | 结束它，`SANDBOX_TIMEOUT` |
//! | 运行期间盯到整组超限 | 立刻结束它，`SANDBOX_MEMORY_LIMIT_EXCEEDED` |
//! | 自己退出或到时限，退出后那一遍读到整组超限 | `SANDBOX_MEMORY_LIMIT_EXCEEDED`（不管退出码是几） |
//! | 没盯到超限，退出后那一遍读不出结论 | 照进程怎么结束的交（退出码／`SANDBOX_TIMEOUT`），并让下次调用重新探测整组上限 |
//!
//! 「读不出结论」是 slice 的目录不在按名字推出来的位置，或者计数文件读不懂：这次判不了有没有超限。探测时
//! 核过「目录在、计数读得懂」（`linux_cgroup_probe.rs`），所以正常走不到；最常见的是 `systemd-run` 自己
//! 没起来，那一层 slice 根本没建。这时做三件事：
//!
//! - 结果不改，退出 0 的也照交。把一个其实跑成了的脚本报成失败、扔掉输出，调用方会重跑，有副作用的脚本
//!   就做了两遍。代价是这一次如果其实超了限（只杀一个进程的系统上主进程可能照常退出），报的是脚本自己的
//!   结果，不是超限。
//! - 记一条带 `CGROUP_EVENTS_UNREADABLE` 和「进程怎么结束的」的日志，它是排查「超了限却没报」的入口。
//! - 作废探测结论（[`GroupGate::invalidate`]），不管进程怎么结束的。一直读不到的话，状态里还写着整组内存
//!   上限在强制，实际上已经判不了；重新探测会再核一遍计数读不读得懂，之后要么恢复，要么落到「给不出」，
//!   状态和实际对得上。
//!
//! 第四行管的是只杀一个进程的系统（Ubuntu 22.04）：被杀的是子进程，主进程可能照常退出 0，也可能一直
//! 等到超时。超限的调用不交输出，和超时一样：里面有进程是被半路杀掉的，输出不完整。
//!
//! 报超限之前这一组必须已经没有进程：先收 slice（里面还有进程的话一起结束）；收不掉就等到里面一个进程
//! 都没有；两样都确认不了，报 `SANDBOX_WAIT_FAILED`（和「主进程退出后还有进程握着输出管道」同一个码），
//! 不报超限。没超限的调用，slice 收不掉只记日志，结果不变。
//!
//! 调用中途被取消（这次调用的 future 被丢弃）时来不及等：丢弃时在后台收。
//!
//! # 长驻 Worker（[`WorkerGroup`]）
//!
//! 宿主不替调用方读 Worker 的结果，所以超限时只做两件事：记一行带 `SANDBOX_MEMORY_LIMIT_EXCEEDED` 的日志，
//! 收掉 slice（整组进程一起结束）。调用方看到的和 Worker 自己退出一样，这一轮不改给它的东西。Worker 结束
//! （拿着的一方把 [`WorkerGroup`] 丢弃）时在后台收 slice。
//!
//! # 应用退出时
//!
//! 后台收要靠运行时还在跑；应用正在退出时可能跑不到，slice 会留下（里面没有进程，不占内存，只是用户
//! 管理器里多一个空单元）。下次启动清（`linux_cgroup_sweep.rs`），用户注销时用户管理器也会带走。

use std::process::ExitStatus;
use std::time::Duration;

use tokio::process::Child;
use tokio::runtime::Handle;
use tokio::task::JoinHandle;

use super::oom::{over_limit_now, Watch, EVENTS_UNREADABLE};
use super::slice::GroupSlice;
use super::{GroupGate, Scope};
use crate::security::sandbox::SandboxError;

/// 丢弃时在后台收掉 slice；已经交出去收过的不再收。
#[derive(Debug)]
struct ReleaseOnDrop {
    slice: Option<GroupSlice>,
    runtime: Handle,
}

impl Drop for ReleaseOnDrop {
    fn drop(&mut self) {
        if let Some(slice) = self.slice.take() {
            // 运行时正在关的时候这个任务可能跑不到，见文件头「应用退出时」。
            drop(self.runtime.spawn(async move {
                slice.release_logged().await;
            }));
        }
    }
}

/// 一次性调用的那一组。起进程之前建，交给 [`supervise`]。
pub(in crate::security::sandbox) struct GroupRun {
    watch: Watch,
    release: ReleaseOnDrop,
}

/// 进程结束以后这一组的结论。
enum GroupEnd {
    Within,
    /// 超限，并且这一组已经没有进程。
    OverLimit,
    /// 超限，但确认不了这一组已经没有进程。
    OverLimitUnsettled,
    /// 没盯到超限，退出后那一遍又读不出结论：不知道超没超限。
    Unknown,
}

impl GroupRun {
    /// 起进程之前调：开始盯（这时 slice 的目录还不在，盯的那一方会等它出现）。
    pub(in crate::security::sandbox) fn start(scope: &Scope, runtime: &Handle) -> Self {
        let slice = scope.slice().clone();
        Self {
            watch: Watch::start(runtime, slice.directory().to_owned()),
            release: ReleaseOnDrop {
                slice: Some(slice),
                runtime: runtime.clone(),
            },
        }
    }

    /// 进程已经结束（自己退出或被结束）以后调：再读一遍计数，收掉 slice。
    async fn finish(mut self) -> GroupEnd {
        let Some(slice) = self.release.slice.clone() else {
            return GroupEnd::Within;
        };
        // 先读再收：收掉以后目录就没了。
        let after = over_limit_now(slice.directory());
        let over = self.watch.seen_over_limit() || after == Some(true);
        let released = slice.release_logged().await;
        // 试过了，成没成都不在丢弃时再试（没成的已经记了日志，留给下次启动）；试到一半这次调用被取消的，丢弃时补上。
        self.release.slice = None;
        let settled = released || slice.emptied().await;
        match (over, settled) {
            (true, true) => GroupEnd::OverLimit,
            (true, false) => GroupEnd::OverLimitUnsettled,
            (false, _) if after.is_none() => GroupEnd::Unknown,
            (false, _) => GroupEnd::Within,
        }
    }
}

/// 等进程结束：自己退出、到 `limit`、或者运行期间盯到整组内存超限（后两种由这里结束它），然后收掉这一组。
/// `group` 是 `None`（这次没套整组上限）时只有前两种。交回什么见文件头的表。`gate` 是这次调用套这一层时
/// 依据的探测结论，只在「没盯到超限、退出后又读不出计数」时作废。
pub(in crate::security::sandbox) async fn supervise(
    process: &mut Child,
    limit: Duration,
    mut group: Option<GroupRun>,
    gate: &GroupGate,
) -> Result<ExitStatus, SandboxError> {
    let waited = tokio::select! {
        waited = tokio::time::timeout(limit, process.wait()) => Some(waited),
        () = seen_over_limit(group.as_mut()) => None,
    };
    let ended = match waited {
        Some(Ok(Ok(status))) => Ok(status),
        Some(Ok(Err(_))) => Err(SandboxError::Wait),
        timed_out_or_over => {
            // 发 SIGKILL 给外层 bwrap 并等它退出。
            let _ = process.kill().await;
            Err(match timed_out_or_over {
                Some(_) => SandboxError::Timeout,
                None => SandboxError::MemoryLimitExceeded,
            })
        }
    };
    let Some(group) = group else {
        return ended;
    };
    match group.finish().await {
        GroupEnd::Within => ended,
        GroupEnd::OverLimit => Err(SandboxError::MemoryLimitExceeded),
        GroupEnd::OverLimitUnsettled => {
            tracing::warn!(
                code = %SandboxError::MemoryLimitExceeded,
                "这次调用整组内存超限，但确认不了这一组进程都已结束，按等待失败报"
            );
            Err(SandboxError::Wait)
        }
        GroupEnd::Unknown => counter_unreadable(ended, gate),
    }
}

/// 没盯到超限、退出以后又读不出计数（文件头表的最后一行）：结果照原样交，记日志，让下次调用重新探测。
fn counter_unreadable(
    ended: Result<ExitStatus, SandboxError>,
    gate: &GroupGate,
) -> Result<ExitStatus, SandboxError> {
    // 退出码（`exit status: 3`）、结束它的信号，或者 `SANDBOX_TIMEOUT` 这样的码。
    let how = match &ended {
        Ok(status) => status.to_string(),
        Err(error) => error.to_string(),
    };
    gate.invalidate();
    tracing::warn!(
        code = EVENTS_UNREADABLE,
        ended = %how,
        "这次调用结束以后读不出整组内存的计数，判不了有没有超限；结果照原样交，下次调用重新探测整组上限"
    );
    ended
}

/// 盯到超限时返回；没套整组上限就一直不返回。
async fn seen_over_limit(group: Option<&mut GroupRun>) {
    match group {
        Some(group) => group.watch.over_limit().await,
        None => std::future::pending().await,
    }
}

/// 长驻 Worker 的那一组。拿着它直到 Worker 结束；丢弃时停止盯、在后台收掉 slice。
#[derive(Debug)]
pub(crate) struct WorkerGroup {
    minder: JoinHandle<()>,
    _release: ReleaseOnDrop,
}

impl WorkerGroup {
    /// Worker 起来以后调。盯到整组超限：记日志，收掉 slice（整组进程一起结束）。
    pub(in crate::security::sandbox) fn guard(scope: &Scope, runtime: &Handle) -> Self {
        let slice = scope.slice().clone();
        let mut watch = Watch::start(runtime, slice.directory().to_owned());
        let minded = slice.clone();
        let minder = runtime.spawn(async move {
            watch.over_limit().await;
            tracing::warn!(
                code = %SandboxError::MemoryLimitExceeded,
                "长驻 Worker 这一组进程超出了整组内存上限，整组结束"
            );
            minded.release_logged().await;
        });
        Self {
            minder,
            _release: ReleaseOnDrop {
                slice: Some(slice),
                runtime: runtime.clone(),
            },
        }
    }
}

impl Drop for WorkerGroup {
    fn drop(&mut self) {
        self.minder.abort();
    }
}

#[cfg(test)]
#[path = "linux_cgroup_run_tests.rs"]
mod tests;

/// 「读不出计数」的那几条。
#[cfg(test)]
#[path = "linux_cgroup_run_unreadable_tests.rs"]
mod unreadable_tests;
