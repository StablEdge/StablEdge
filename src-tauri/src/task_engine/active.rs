//! 引擎进程内的活动运行表与取消令牌。
//!
//! 同一任务的互斥有两层：调度侧看 `runs_index`（`task_sched::guard`），引擎侧看这张表（同一任务
//! 同一时刻只登记一条）。取消只置令牌，正在跑的节点在下一个等待点退出。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use tokio::sync::Notify;

use crate::commands::task_storage::types::TaskTrigger;

/// 取消令牌：置位后所有等待 [`CancelToken::cancelled`] 的地方立刻醒来。
#[derive(Default)]
pub(crate) struct CancelToken {
    flag: AtomicBool,
    notify: Notify,
}

impl CancelToken {
    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }

    /// 等到被取消（已取消时立即返回）。
    pub async fn cancelled(&self) {
        loop {
            // 先建等待再查标志：`notify_waiters` 对已建未轮询的等待同样生效，不会漏掉。
            let notified = self.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

/// 一条正在跑的运行。
/// `TaskTrigger` 是生成类型、没有 `Debug`，这里也不派生。
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct ActiveRun {
    pub run_id: String,
    pub task_id: String,
    pub trigger: TaskTrigger,
    pub started_at: String,
}

struct Entry {
    run: ActiveRun,
    token: Arc<CancelToken>,
}

fn table() -> std::sync::MutexGuard<'static, HashMap<String, Entry>> {
    static TABLE: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    TABLE
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// 登记一条运行；同一任务已有运行时返回 `None`（不登记）。
pub(crate) fn register(run: ActiveRun) -> Option<Arc<CancelToken>> {
    let mut table = table();
    if table.values().any(|entry| entry.run.task_id == run.task_id) {
        return None;
    }
    let token = Arc::new(CancelToken::default());
    table.insert(
        run.run_id.clone(),
        Entry {
            run,
            token: token.clone(),
        },
    );
    Some(token)
}

/// 运行结束（无论终态）后摘掉。
pub(crate) fn finish(run_id: &str) {
    table().remove(run_id);
}

/// 取消一条运行；不在表里返回 `false`。
pub(crate) fn cancel(run_id: &str) -> bool {
    match table().get(run_id) {
        Some(entry) => {
            entry.token.cancel();
            true
        }
        None => false,
    }
}

/// 当前在跑的运行（按开始时间排序）。
pub(crate) fn snapshot() -> Vec<ActiveRun> {
    let mut runs: Vec<ActiveRun> = table().values().map(|entry| entry.run.clone()).collect();
    runs.sort_by(|a, b| a.started_at.cmp(&b.started_at));
    runs
}

/// 某个任务在本进程里是否有运行。
pub(crate) fn task_is_active(task_id: &str) -> bool {
    table().values().any(|entry| entry.run.task_id == task_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(run_id: &str, task_id: &str) -> ActiveRun {
        ActiveRun {
            run_id: run_id.into(),
            task_id: task_id.into(),
            trigger: TaskTrigger::Manual,
            started_at: String::new(),
        }
    }

    #[test]
    fn one_run_per_task_and_cancel_reaches_the_token() {
        let token = register(run("active-r1", "active-t1")).expect("first run registers");
        assert!(register(run("active-r2", "active-t1")).is_none());
        assert!(task_is_active("active-t1"));
        assert!(cancel("active-r1"));
        assert!(token.is_cancelled());
        finish("active-r1");
        assert!(!cancel("active-r1"));
        assert!(!task_is_active("active-t1"));
    }

    #[tokio::test]
    async fn cancelled_returns_once_cancelled() {
        let token = Arc::new(CancelToken::default());
        let waiter = {
            let token = token.clone();
            tokio::spawn(async move { token.cancelled().await })
        };
        token.cancel();
        waiter.await.expect("waiter finishes");
    }
}
