//! `/secure/search` 的本地 rg 并发上限：只排队，不拒绝。
//!
//! 为什么要有：子代理并行时会同时发起多次全仓检索，每次一个 rg 进程吃满磁盘与 CPU，
//! 叠加起来会把宿主与前端一起拖慢。排队时间由调用方计入原有的检索总超时，
//! 不新增拒绝路径（不用 `try_acquire`）。

use std::future::Future;

use tokio::sync::Semaphore;

/// 同时在跑的本地 rg 检索数。
pub(crate) const SEARCH_MAX_CONCURRENCY: usize = 4;

static SEARCH_PERMITS: Semaphore = Semaphore::const_new(SEARCH_MAX_CONCURRENCY);

/// 拿到全局检索 permit 后再执行 `work`，permit 持有到 `work` 结束。
pub(crate) async fn queued<F: Future>(work: F) -> F::Output {
    queued_on(&SEARCH_PERMITS, work).await
}

/// 同 [`queued`]，信号量由调用方给（单测注入小容量）。
pub(crate) async fn queued_on<F: Future>(permits: &Semaphore, work: F) -> F::Output {
    // 信号量从不 close；拿不到只可能是关停，此时照常执行，不新增失败路径。
    let _permit = permits.acquire().await.ok();
    work.await
}

#[cfg(test)]
#[path = "search_throttle_tests.rs"]
mod tests;
