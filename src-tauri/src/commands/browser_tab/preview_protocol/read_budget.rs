//! 整块读取的进程级在途字节预算（Q186 返工 #4）。
//!
//! 预览协议每个请求各开一个 `spawn_blocking`，不带 Range 的子资源会被整块读进内存，
//! 页面同时请求多个大文件时峰值内存约为「并发数 × 文件大小 × 2」。这里用一个原子计数
//! 记下所有正在整块读入、尚未交给 WebView 的字节：读之前预占，预占失败（超出预算）
//! 由调用方返回 503 `PREVIEW_READ_BUFFER_UNAVAILABLE`；[`ReadPermit`] 被 drop 时释放，
//! 正常返回、读失败、panic 展开都会走到 drop，不会漏还。

use super::constants::PREVIEW_INFLIGHT_READ_BUDGET_BYTES;
use std::sync::atomic::{AtomicU64, Ordering};

/// 一份在途字节预算：`limit` 是上限，`in_flight` 是当前已预占的字节数。
#[derive(Debug)]
pub(crate) struct ReadBudget {
    in_flight: AtomicU64,
    limit: u64,
}

impl ReadBudget {
    /// 新建一份预算（测试注入小值；生产用 [`global_read_budget`]）。
    pub(crate) const fn new(limit: u64) -> Self {
        Self {
            in_flight: AtomicU64::new(0),
            limit,
        }
    }

    /// 预占 `bytes`：预占后合计不超过上限才成功，否则返回 `None` 且不改计数。
    pub(crate) fn try_acquire(&self, bytes: u64) -> Option<ReadPermit<'_>> {
        self.in_flight
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |current| {
                current
                    .checked_add(bytes)
                    .filter(|next| *next <= self.limit)
            })
            .ok()
            .map(|_| ReadPermit {
                budget: self,
                bytes,
            })
    }

    /// 当前已预占的字节数。
    pub(crate) fn in_flight(&self) -> u64 {
        self.in_flight.load(Ordering::Acquire)
    }
}

/// 预占凭据（RAII）：drop 时把预占的字节还给预算。
#[derive(Debug)]
pub(crate) struct ReadPermit<'a> {
    budget: &'a ReadBudget,
    bytes: u64,
}

impl Drop for ReadPermit<'_> {
    fn drop(&mut self) {
        self.budget
            .in_flight
            .fetch_sub(self.bytes, Ordering::AcqRel);
    }
}

static GLOBAL_READ_BUDGET: ReadBudget = ReadBudget::new(PREVIEW_INFLIGHT_READ_BUDGET_BYTES);

/// 进程级预算，上限 [`PREVIEW_INFLIGHT_READ_BUDGET_BYTES`]。
pub(crate) fn global_read_budget() -> &'static ReadBudget {
    &GLOBAL_READ_BUDGET
}

#[cfg(test)]
mod tests {
    use super::super::constants::PREVIEW_SUBRESOURCE_MAX_BYTES;
    use super::*;

    const LIMIT: u64 = 10;

    #[test]
    fn budget_admits_within_limit_and_rejects_over_limit() {
        let budget = ReadBudget::new(LIMIT);
        let first = budget.try_acquire(LIMIT - 1).expect("预算内放行");
        assert_eq!(budget.in_flight(), LIMIT - 1);
        assert!(budget.try_acquire(2).is_none(), "超预算不放行");
        assert_eq!(budget.in_flight(), LIMIT - 1, "失败的预占不改计数");
        let second = budget.try_acquire(1).expect("恰好用满放行");
        assert_eq!(budget.in_flight(), LIMIT);
        drop(first);
        drop(second);
        assert_eq!(budget.in_flight(), 0);
    }

    #[test]
    fn released_permit_lets_the_next_read_through() {
        let budget = ReadBudget::new(LIMIT);
        let permit = budget.try_acquire(LIMIT).unwrap();
        assert!(budget.try_acquire(1).is_none());
        drop(permit);
        assert!(budget.try_acquire(LIMIT).is_some(), "释放后能再次放行");
    }

    #[test]
    fn permit_is_released_on_panic() {
        let budget = ReadBudget::new(LIMIT);
        let result = std::panic::catch_unwind(|| {
            let _permit = budget.try_acquire(LIMIT).unwrap();
            panic!("读取中途 panic");
        });
        assert!(result.is_err());
        assert_eq!(budget.in_flight(), 0, "panic 展开时也要释放");
    }

    #[test]
    fn global_budget_fits_one_max_size_subresource() {
        const { assert!(PREVIEW_INFLIGHT_READ_BUDGET_BYTES >= PREVIEW_SUBRESOURCE_MAX_BYTES) };
        let budget = ReadBudget::new(PREVIEW_INFLIGHT_READ_BUDGET_BYTES);
        assert!(budget.try_acquire(PREVIEW_SUBRESOURCE_MAX_BYTES).is_some());
    }
}
