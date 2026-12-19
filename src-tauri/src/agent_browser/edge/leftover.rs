//! 启动失败后留下的进程：首次启动的 Job 里可能还有旧壳拉起的新版进程，占着同一个 profile。
//! 用原 profile 兜底启动之前，必须先把它们结束并等它们真正退出，否则新进程会撞上
//! ProcessSingleton，被当成「同 profile 已有实例」移交退出。
//!
//! Linux 上没有 Job（整个进程组由 `child` 结束），[`JobLeftover`] 包的是造不出值的占位类型，
//! 永远不会有残留进程交到这里；留着同名类型是为了让 `process.rs` 不分平台。

#[cfg(windows)]
use crate::process::windows_job::KillOnDropJob;
use std::time::{Duration, Instant};

/// 兜底启动前等残留进程退出的上限；超时照样启动，只记 warn。
pub const REAP_TIMEOUT: Duration = Duration::from_secs(2);
/// 轮询残留进程是否退完的间隔。
const REAP_POLL_INTERVAL: Duration = Duration::from_millis(50);
/// 结束残留进程时给的退出码，与 Chromium 自己的退出码区分开。
#[cfg(windows)]
const LEFTOVER_EXIT_CODE: u32 = 1;

/// 一次失败启动留下、还没回收的进程。
///
/// 要求 `Sync`：兜底分支跨 `.await` 借用 [`super::launch_plan::LaunchFailure`]，
/// 它不 `Sync` 的话整个启动 future 就不是 `Send`，进不了多线程运行时。
pub trait Leftover: Send + Sync + std::fmt::Debug {
    /// 结束全部残留进程（异步生效）。
    fn terminate(&self);
    /// 是否已全部退出；查询失败按「已退出」算，不能因为诊断不了就卡住启动。
    fn is_drained(&self) -> bool;
}

/// 首次启动的 Kill-on-close Job。drop 时关句柄，系统随后异步结束里面的进程。
#[cfg(windows)]
pub struct JobLeftover(pub KillOnDropJob);

#[cfg(windows)]
impl std::fmt::Debug for JobLeftover {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("JobLeftover").finish()
    }
}

#[cfg(windows)]
impl Leftover for JobLeftover {
    fn terminate(&self) {
        if let Err(error) = self.0.terminate(LEFTOVER_EXIT_CODE) {
            tracing::warn!(
                target: "stabledge::agent_browser",
                %error,
                "terminate leftover Edge job failed"
            );
        }
    }

    fn is_drained(&self) -> bool {
        !matches!(self.0.active_processes(), Ok(active) if active > 0)
    }
}

/// Linux 版：包着造不出值的 [`super::TreeGuard`]，所以自己也造不出来，下面的方法都走不到。
#[cfg(target_os = "linux")]
pub struct JobLeftover(pub super::TreeGuard);

#[cfg(target_os = "linux")]
impl std::fmt::Debug for JobLeftover {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("JobLeftover").finish()
    }
}

#[cfg(target_os = "linux")]
impl Leftover for JobLeftover {
    fn terminate(&self) {
        match self.0 {}
    }

    fn is_drained(&self) -> bool {
        match self.0 {}
    }
}

/// 结束残留进程，最多等 `budget` 让它们退完。返回是否在时限内退完（没有残留算退完）。
pub async fn reap(leftover: Option<Box<dyn Leftover>>, budget: Duration) -> bool {
    let Some(leftover) = leftover else {
        return true;
    };
    leftover.terminate();
    let deadline = Instant::now() + budget;
    while !leftover.is_drained() {
        if Instant::now() >= deadline {
            tracing::warn!(
                target: "stabledge::agent_browser",
                budget_ms = budget.as_millis() as u64,
                "leftover Edge processes still running after terminate; launching anyway"
            );
            return false;
        }
        tokio::time::sleep(REAP_POLL_INTERVAL).await;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[tokio::test]
    async fn an_empty_job_is_drained_at_once() {
        let job = KillOnDropJob::create(0).expect("create job");
        let leftover: Box<dyn Leftover> = Box::new(JobLeftover(job));
        assert!(leftover.is_drained());
        assert!(reap(Some(leftover), REAP_TIMEOUT).await);
    }

    #[tokio::test]
    async fn nothing_to_reap_is_drained() {
        assert!(reap(None, REAP_TIMEOUT).await);
    }
}
