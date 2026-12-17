//! 记忆写入单写队列（Q-286）。
//!
//! 11-30 21:0x 约 20 个对话同时写记忆，每个写请求各开一条 `user.db` 连接抢 `BEGIN IMMEDIATE`，
//! 读、搜也跟着排在库锁后面，`/secure/memory/*` 成片超时。这里把长期记忆与会话级记忆的
//! append / update / forget 收进一条有界队列，由一个专用线程按到达顺序逐个执行；读、搜、取
//! 不进队列，借连接池并发执行（见 `db.rs`）。
//!
//! 约定：
//! - 入队等空位与排到执行共用一个截止时间：等不到空位、或排到时已过截止时间（调用方已放弃），
//!   这次写入**不执行**，回 [`QueueError::Busy`]。不会在调用方走了以后再悄悄写入。
//! - 任务 panic 只影响它自己：线程用 `catch_unwind` 兜住继续处理后面的任务，调用方拿到
//!   [`QueueError::Lost`]。
//! - 线程不长期占着连接：每个任务向连接池借、用完还，切换账号时的 `evict` 约定照旧成立。

use super::constants::{MEMORY_WRITER_THREAD_NAME, MEMORY_WRITE_SLOW_LOG};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::time::{Duration, Instant};
use tokio::sync::mpsc::error::SendTimeoutError;
use tokio::sync::{mpsc, oneshot};

type Job = Box<dyn FnOnce() + Send + 'static>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum QueueError {
    /// 队列满等不到空位，或排到时已过截止时间；写入没有执行。
    Busy,
    /// 写入线程不在了，或任务 panic；写入结果未知。
    Lost,
}

pub(super) struct WriteQueue {
    tx: mpsc::Sender<Job>,
}

impl WriteQueue {
    /// 建队列并起写入线程。线程起不来时队列照样建，之后每次提交都回 [`QueueError::Lost`]。
    pub(super) fn start(capacity: usize) -> Self {
        let (tx, mut rx) = mpsc::channel::<Job>(capacity.max(1));
        let spawned = std::thread::Builder::new()
            .name(MEMORY_WRITER_THREAD_NAME.to_string())
            .spawn(move || {
                while let Some(job) = rx.blocking_recv() {
                    if catch_unwind(AssertUnwindSafe(job)).is_err() {
                        tracing::error!(event = "memory_write_panic", "memory write job panicked");
                    }
                }
            });
        if let Err(error) = spawned {
            tracing::error!(error = %error, "memory writer thread failed to start");
        }
        Self { tx }
    }

    /// 排队执行 `job`，等它的结果。`wait` 是从现在起到开始执行的最长等待。
    pub(super) async fn submit<T, F>(&self, wait: Duration, job: F) -> Result<T, QueueError>
    where
        T: Send + 'static,
        F: FnOnce() -> T + Send + 'static,
    {
        let enqueued_at = Instant::now();
        let deadline = enqueued_at + wait;
        let (done_tx, done_rx) = oneshot::channel::<Result<T, QueueError>>();
        let wrapped: Job = Box::new(move || {
            let started_at = Instant::now();
            if started_at > deadline {
                let _ = done_tx.send(Err(QueueError::Busy));
                return;
            }
            let value = job();
            log_if_slow(started_at - enqueued_at, started_at.elapsed());
            let _ = done_tx.send(Ok(value));
        });
        match self.tx.send_timeout(wrapped, wait).await {
            Ok(()) => {}
            Err(SendTimeoutError::Timeout(_)) => return Err(QueueError::Busy),
            Err(SendTimeoutError::Closed(_)) => return Err(QueueError::Lost),
        }
        done_rx.await.unwrap_or(Err(QueueError::Lost))
    }

    /// 当前排队中的任务数（不含正在执行的那个）。
    #[cfg(test)]
    pub(super) fn queued(&self) -> usize {
        self.tx.max_capacity() - self.tx.capacity()
    }
}

/// 只记数字，不记正文。
fn log_if_slow(waited: Duration, ran: Duration) {
    if waited + ran >= MEMORY_WRITE_SLOW_LOG {
        tracing::info!(
            event = "memory_write_slow",
            waited_ms = waited.as_millis() as u64,
            ran_ms = ran.as_millis() as u64,
            "memory write queued or ran slowly"
        );
    }
}

#[cfg(test)]
#[path = "write_queue_tests.rs"]
mod tests;
