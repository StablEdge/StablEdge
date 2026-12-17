//! 首次铺授权任务的运行状态（仅 Windows），供 `windows_grant_job` 用：全局任务表、等待者、
//! 取消 / 放弃判定与进度（已处理对象数）。

use crate::security::sandbox::SandboxError;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// 没有等待者超过这么久就当作被放弃（用户停止了工具调用、Sidecar 已退出），任务自行停下。
/// 要长于 Sidecar 两次重试之间的空档。
pub(super) const ABANDON_GRACE: Duration = Duration::from_secs(30);
/// 等待者查看任务结果的间隔。
pub(super) const POLL_INTERVAL: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Outcome {
    Done,
    Failed,
    Cancelled,
}

pub(super) struct Job {
    /// 登记是上次中断留下的 `Pending`：这次是续铺。
    resumed: bool,
    pub(super) processed: AtomicU64,
    pub(super) cancel: AtomicBool,
    waiters: AtomicUsize,
    pub(super) last_touch: Mutex<Instant>,
    pub(super) outcome: Mutex<Option<Outcome>>,
}

impl Job {
    pub(super) fn new(resumed: bool) -> Self {
        Self {
            resumed,
            processed: AtomicU64::new(0),
            cancel: AtomicBool::new(false),
            waiters: AtomicUsize::new(0),
            last_touch: Mutex::new(Instant::now()),
            outcome: Mutex::new(None),
        }
    }

    fn touch(&self) {
        *self
            .last_touch
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Instant::now();
    }

    pub(super) fn outcome(&self) -> Option<Outcome> {
        *self.outcome.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) fn should_stop(&self) -> bool {
        if self.cancel.load(Ordering::Relaxed) {
            return true;
        }
        let idle = self
            .last_touch
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .elapsed();
        self.waiters.load(Ordering::Relaxed) == 0 && idle > ABANDON_GRACE
    }
}

static JOBS: Mutex<Option<HashMap<String, Arc<Job>>>> = Mutex::new(None);

pub(super) fn jobs() -> MutexGuard<'static, Option<HashMap<String, Arc<Job>>>> {
    JOBS.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(super) fn running(digest: &str) -> Option<Arc<Job>> {
    jobs().get_or_insert_with(HashMap::new).get(digest).cloned()
}

/// 等待者：在场期间任务不会被当作放弃；离开（含 future 被丢弃）时刷新最后在场时刻。
pub(super) struct Waiter(pub(super) Arc<Job>);

impl Waiter {
    pub(super) fn new(job: Arc<Job>) -> Self {
        job.waiters.fetch_add(1, Ordering::Relaxed);
        job.touch();
        Self(job)
    }
}

impl Drop for Waiter {
    fn drop(&mut self) {
        self.0.touch();
        self.0.waiters.fetch_sub(1, Ordering::Relaxed);
    }
}

pub(super) fn preparing(job: &Job) -> SandboxError {
    let processed = job.processed.load(Ordering::Relaxed);
    if job.resumed {
        SandboxError::PrepareResuming { processed }
    } else {
        SandboxError::Preparing { processed }
    }
}

pub(super) fn forget(digest: &str, job: &Arc<Job>) {
    let mut guard = jobs();
    let table = guard.get_or_insert_with(HashMap::new);
    if table
        .get(digest)
        .is_some_and(|current| Arc::ptr_eq(current, job))
    {
        table.remove(digest);
    }
}
