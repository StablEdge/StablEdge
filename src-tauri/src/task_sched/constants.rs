//! 调度域常量（零魔法值，基线 §1.2；本文件 ≤150 行）。

/// tick 间隔（秒）。到期判定按绝对时间戳，误差容忍 ±1 tick（设计 §7）。
pub const TICK_INTERVAL_SECS: u64 = 30;

/// 全局同时活跃（queued / running）的调度 run 上限（跨任务，guard 检查）。
pub const MAX_GLOBAL_ACTIVE_RUNS: usize = 3;

/// 活跃 run 的失活门槛（秒）：前端崩溃等异常导致记录停留在非终态时，
/// 超过该时长不再阻塞该任务的下一次调度（防止僵尸 queued 永久锁死任务）。
pub const STALE_ACTIVE_RUN_SECS: i64 = 6 * 60 * 60;

/// 调度器生成的 run_id 前缀（与前端手动 run 的 `run-` 前缀区分，便于排障）。
pub const SCHED_RUN_ID_PREFIX: &str = "run-sched-";

/// interval 调度的最小间隔（分钟）：防止 `expr` 填 0 导致 tick 级轮转。
pub const MIN_INTERVAL_MINUTES: u64 = 1;

#[cfg(test)]
mod tests {
    use super::*;

    /// 常量锁值：调度节奏 / 并发约束是行为协议，改动必须显式过评审。
    #[test]
    fn sched_constants_lock_values() {
        assert_eq!(TICK_INTERVAL_SECS, 30);
        assert_eq!(MAX_GLOBAL_ACTIVE_RUNS, 3);
        assert_eq!(STALE_ACTIVE_RUN_SECS, 21_600);
        assert_eq!(SCHED_RUN_ID_PREFIX, "run-sched-");
        assert_eq!(MIN_INTERVAL_MINUTES, 1);
    }
}
