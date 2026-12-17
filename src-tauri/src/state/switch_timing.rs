//! 账号作用域切换 / 退出登录卡死排查（0003）的脱敏耗时日志。
//!
//! 只加日志、不改加锁顺序与超时：等锁前记一条「开始等待」，拿到锁后记耗时，超过
//! [`LOCK_WAIT_WARN_MS`] 升为 warn；`abort_slot` 记每个流槽的取消耗时。字段只有锁名、
//! 阶段、毫秒数与是否完成，不记 thread_id、账号、token 或任何用户数据。

use std::future::Future;
use std::time::Instant;

/// 等锁超过这个毫秒数打 warn（切换时各锁正常只等几毫秒）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) const LOCK_WAIT_WARN_MS: u64 = 1_000;
/// 单个流槽取消超过这个毫秒数打 warn（`abort_slot` 自身等待上限是 5 秒）。
pub(crate) const ABORT_SLOT_WARN_MS: u64 = 2_000;

/// 日志 key（写进 `key` 字段，便于按 key 检索）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) const LOCK_WAIT_LOG_KEY: &str = "account_switch.lock_wait";
pub(crate) const ABORT_SLOT_LOG_KEY: &str = "agent.abort_slot";

/// 等锁的阶段。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) const STAGE_WAIT_START: &str = "wait_start";
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) const STAGE_ACQUIRED: &str = "acquired";

/// 账号切换里要等的锁（与 `AppState` 字段一一对应）。
pub(crate) mod lock_name {
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ACCOUNT_SCOPE_SWITCH: &str = "account_scope_switch_lock";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const ACCOUNT_SCOPE_WRITE: &str = "account_scope_write_lock";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const CONVERSATIONS_INDEX: &str = "conversations_index_lock";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const TASK_INDEX: &str = "task_index_lock";
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub const SIDECAR_LIFECYCLE: &str = "sidecar_lifecycle_lock";
}

pub(crate) fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// 达到阈值即算慢（阈值本身也报，方便按阈值复现）。
pub(crate) fn is_slow(elapsed_ms: u64, threshold_ms: u64) -> bool {
    elapsed_ms >= threshold_ms
}

/// 等 `acquire`（拿锁的 future）完成并记录等待耗时；返回值原样交回，guard 生命周期不变。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) async fn timed_lock<G>(lock: &'static str, acquire: impl Future<Output = G>) -> G {
    tracing::info!(
        key = LOCK_WAIT_LOG_KEY,
        lock,
        stage = STAGE_WAIT_START,
        "{LOCK_WAIT_LOG_KEY}"
    );
    let started = Instant::now();
    let guard = acquire.await;
    let wait_ms = elapsed_ms(started);
    if is_slow(wait_ms, LOCK_WAIT_WARN_MS) {
        tracing::warn!(
            key = LOCK_WAIT_LOG_KEY,
            lock,
            stage = STAGE_ACQUIRED,
            wait_ms,
            threshold_ms = LOCK_WAIT_WARN_MS,
            "{LOCK_WAIT_LOG_KEY}"
        );
    } else {
        tracing::info!(
            key = LOCK_WAIT_LOG_KEY,
            lock,
            stage = STAGE_ACQUIRED,
            wait_ms,
            "{LOCK_WAIT_LOG_KEY}"
        );
    }
    guard
}

/// 记录一个流槽的取消耗时；`completed == false` 表示等 send task 收尾超时。
pub(crate) fn log_abort_slot(started: Instant, completed: bool) {
    let elapsed_ms = elapsed_ms(started);
    if !completed || is_slow(elapsed_ms, ABORT_SLOT_WARN_MS) {
        tracing::warn!(
            key = ABORT_SLOT_LOG_KEY,
            elapsed_ms,
            completed,
            threshold_ms = ABORT_SLOT_WARN_MS,
            "{ABORT_SLOT_LOG_KEY}"
        );
    } else {
        tracing::info!(
            key = ABORT_SLOT_LOG_KEY,
            elapsed_ms,
            completed,
            "{ABORT_SLOT_LOG_KEY}"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slow_threshold_is_inclusive() {
        assert!(!is_slow(LOCK_WAIT_WARN_MS - 1, LOCK_WAIT_WARN_MS));
        assert!(is_slow(LOCK_WAIT_WARN_MS, LOCK_WAIT_WARN_MS));
        assert!(is_slow(u64::MAX, ABORT_SLOT_WARN_MS));
    }

    #[tokio::test]
    async fn timed_lock_returns_the_acquired_guard() {
        let lock = tokio::sync::Mutex::new(7_u8);
        let guard = timed_lock(lock_name::TASK_INDEX, lock.lock()).await;
        assert_eq!(*guard, 7);
        // guard 仍持有锁：timed_lock 不会提前释放。
        assert!(lock.try_lock().is_err());
    }

    #[test]
    fn elapsed_ms_of_a_fresh_instant_is_small() {
        assert!(elapsed_ms(Instant::now()) < LOCK_WAIT_WARN_MS);
    }
}
