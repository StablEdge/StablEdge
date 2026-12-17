//! 正文保存的耗时与撞锁失败打点。
//!
//! 只记步骤名、thread id、段数与毫秒数，不记正文（脱敏）。

use std::time::{Duration, Instant};

use crate::storage::db::busy::is_busy;

/// 单步保存（整段保存 / 增量保存 / 重建索引）超过这个耗时打 warn。
pub(super) const SAVE_SLOW_WARN_THRESHOLD: Duration = Duration::from_millis(2_000);

/// 耗时是否超过 [`SAVE_SLOW_WARN_THRESHOLD`]，超过才打慢保存日志。
pub(super) fn is_slow(elapsed: Duration) -> bool {
    elapsed > SAVE_SLOW_WARN_THRESHOLD
}

/// 执行 `f`，耗时超阈值时打 warn；结果原样返回。
pub(super) fn timed<T>(
    op: &'static str,
    thread_id: &str,
    segments: i64,
    f: impl FnOnce() -> rusqlite::Result<T>,
) -> rusqlite::Result<T> {
    let started = Instant::now();
    let result = f();
    let elapsed = started.elapsed();
    if is_slow(elapsed) {
        let elapsed_ms = elapsed.as_millis();
        tracing::warn!(op, thread_id, segments, elapsed_ms, "thread save slow");
    }
    result
}

/// 同 [`timed`]，用于已带 BUSY 退避的整步：退避用尽仍撞锁时再打一条 warn。
pub(super) fn timed_retrying<T>(
    op: &'static str,
    thread_id: &str,
    segments: i64,
    f: impl FnOnce() -> rusqlite::Result<T>,
) -> rusqlite::Result<T> {
    let started = Instant::now();
    let result = timed(op, thread_id, segments, f);
    if let Err(error) = &result {
        if is_busy(error) {
            let elapsed_ms = started.elapsed().as_millis();
            tracing::warn!(
                op,
                thread_id,
                segments,
                elapsed_ms,
                %error,
                "thread save gave up after busy retries"
            );
        }
    }
    result
}

#[cfg(test)]
#[path = "save_timing_tests.rs"]
mod tests;
