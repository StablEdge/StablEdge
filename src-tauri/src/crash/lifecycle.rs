//! 全局 sidecar lifecycle 快照（P7-7 PR-F 拆分）。
//!
//! `OnceLock<RwLock<...>>`：第一次访问时把 `RwLock` 装进去，之后所有
//! [`record_lifecycle`] 与 panic hook 内部的 [`current_lifecycle`] 共享
//! 同一把锁。单实例 callback 与 setup 后台任务都可以并发推进。

use std::sync::{OnceLock, RwLock};

use crate::state::SidecarLifecycle;

static LIFECYCLE_SNAPSHOT: OnceLock<RwLock<SidecarLifecycle>> = OnceLock::new();

fn lifecycle_cell() -> &'static RwLock<SidecarLifecycle> {
    LIFECYCLE_SNAPSHOT.get_or_init(|| RwLock::new(SidecarLifecycle::Unknown))
}

/// `state::emit_sidecar_ready` / `state::emit_sidecar_failed` 推进时调用，
/// 把最新的 [`SidecarLifecycle`] 同步刻进全局缓存。失败（poisoned lock）
/// 时静默吞掉——panic hook 后续仍能拿到上一次成功的快照或 fallback
/// `Unknown`，不能因为缓存写失败让业务路径再 panic 一次。
pub fn record_lifecycle(snapshot: SidecarLifecycle) {
    if let Ok(mut guard) = lifecycle_cell().write() {
        *guard = snapshot;
    }
}

/// panic hook 内部读取生命周期快照。
///
/// 用 `try_read` 而不是 `read`：hook 必须 best-effort、永不阻塞。锁正在
/// 被写持有 / poisoned 时 fallback 到 `Unknown`，下游 JSON 序列化结果
/// 仍然合法，只是少一条诊断字段。
///
/// `pub(crate)` 暴露面：`state::mod` 的"业务生命周期写 → crash 全局缓存
/// 同步"不变量回归测试需要从外部读到当前缓存值；其他模块禁止依赖。
pub(crate) fn current_lifecycle() -> SidecarLifecycle {
    match lifecycle_cell().try_read() {
        Ok(guard) => guard.clone(),
        Err(_) => SidecarLifecycle::Unknown,
    }
}

/// 测试串行化锁：跨 crate 内任意触碰 `LIFECYCLE_SNAPSHOT` 的测试**必须**
/// 在持有这把进程级互斥锁之后才可以读 / 写全局缓存。
///
/// 背景：`cargo test` 默认并行；`record_lifecycle` / `current_lifecycle`
/// / `set_lifecycle_snapshot` 都直接读写 process-global
/// `OnceLock<RwLock<...>>`。两条测试同时跑：
///
/// - `crash::lifecycle::tests::lifecycle_snapshot_record_then_read_round_trip`
/// - `state::tests::set_lifecycle_snapshot_propagates_to_crash_global_cache`
///
/// 每条都依赖"自己 record 之后立刻读到自己的值"。并行时另一线程的
/// `record` 会悄悄改写全局快照，导致偶发 panic。本锁让这类"写 → 立即
/// 断言"序列对全局快照独占可见。
///
/// 该锁**只**在 `cfg(test)` 编译期可见：业务路径不需要、也不允许依赖它。
#[cfg(test)]
pub(crate) static TEST_LIFECYCLE_MUTEX: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lifecycle_snapshot_record_then_read_round_trip() {
        // 与 `state::tests::set_lifecycle_snapshot_propagates_*` 共享
        // process-global `LIFECYCLE_SNAPSHOT`，并行测试会互相覆盖。
        // `TEST_LIFECYCLE_MUTEX` 让"写 → 立即断言"对全局快照独占可见。
        // `unwrap_or_else` 容忍 poisoned 锁（其它测试 panic 时应继续验证语义）。
        let _guard = TEST_LIFECYCLE_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        record_lifecycle(SidecarLifecycle::ready(18731));
        match current_lifecycle() {
            SidecarLifecycle::Ready { generation } => assert_eq!(generation, 18731),
            other => panic!("expected Ready, got {other:?}"),
        }

        record_lifecycle(SidecarLifecycle::failed("E", "boom", true));
        match current_lifecycle() {
            SidecarLifecycle::Failed {
                code,
                message,
                retryable,
            } => {
                assert_eq!(code, "E");
                assert_eq!(message, "boom");
                assert!(retryable);
            }
            other => panic!("expected Failed, got {other:?}"),
        }
    }
}
