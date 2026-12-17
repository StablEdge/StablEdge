//! 对话定时的数值常量（零魔法值；本文件 ≤150 行）。sidecar 镜像在
//! `python/app/tools/schedule_constants.py`（S1），两边值必须一致（锁值测试见文件末尾）。
//! 重复定时不过期（用户 11-11 定），没有 TTL 常量。

/// 每个对话的活跃定时项（active + paused）上限。
pub const THREAD_SCHEDULE_MAX_PER_THREAD: u32 = 10;
/// 全局（本账号）活跃定时项（active + paused）上限。
pub const THREAD_SCHEDULE_MAX_PER_USER: u32 = 50;
/// 单次任务最远可约到登记时本地墙钟加这么多个日历年（恰好 15 年可以，多一分钟不行）。
pub const THREAD_SCHEDULE_ONCE_MAX_AHEAD_YEARS: u32 = 15;
/// 重复任务的最小间隔（分钟），与 task_sched 的 `MIN_INTERVAL_MINUTES` 一致。
pub const THREAD_SCHEDULE_MIN_INTERVAL_MINUTES: u32 = 1;
/// 间隔小于它（分钟）即视为高频：preview / Dto 带 `high_frequency = true`。
pub const THREAD_SCHEDULE_HIGH_FREQUENCY_WARN_MINUTES: u32 = 15;
/// 错过超过这么多天不再补跑，只记一条 skipped 运行记录。
pub const THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS: i64 = 7;
/// 按 schedule_id 哈希得到的固定延后上限（秒），错开整点洪峰。
pub const THREAD_SCHEDULE_JITTER_MAX_SECONDS: i64 = 120;
/// jitter 另不超过周期的这么多分之一（每分钟一次的任务最多延后 6 秒）。
pub const THREAD_SCHEDULE_JITTER_PERIOD_DIVISOR: i64 = 10;
/// 实际入队比应到时间（含 jitter）晚超过它（秒）即标「延迟执行」。
pub const THREAD_SCHEDULE_DELAYED_THRESHOLD_SECONDS: i64 = 300;
/// `prompt` 最大字符数（按 Unicode 标量计）。
pub const THREAD_SCHEDULE_PROMPT_MAX_CHARS: usize = 2000;
/// `title` 最大字符数（按 Unicode 标量计）。
pub const THREAD_SCHEDULE_TITLE_MAX_CHARS: usize = 40;
/// 运行记录最多保留的条数（只算终态，超出按完成时间从旧到新删）。
pub const THREAD_SCHEDULE_RUN_RETENTION_MAX_ROWS: i64 = 200;
/// 终态运行记录与已取消定时项的最长保留天数。
pub const THREAD_SCHEDULE_RUN_RETENTION_DAYS: i64 = 90;
/// preview / Dto 的 `next_runs` 条数（「接下来 3 次」）。
pub const THREAD_SCHEDULE_NEXT_RUNS_COUNT: usize = 3;
/// `years_from_now` 达到它（整年）时，确认卡才显示「N 年后」。
pub const THREAD_SCHEDULE_YEARS_HINT_MIN_YEARS: u32 = 1;
/// hourly 规则 `every_hours` 的取值范围与缺省值。
pub const THREAD_SCHEDULE_HOURLY_MIN_EVERY_HOURS: u32 = 1;
pub const THREAD_SCHEDULE_HOURLY_MAX_EVERY_HOURS: u32 = 23;
pub const THREAD_SCHEDULE_HOURLY_DEFAULT_EVERY_HOURS: u32 = 1;
/// `thread_schedule_runs_list` 单页上限（`limit` 超出时钳到它，0 取它）。
pub const THREAD_SCHEDULE_RUNS_PAGE_MAX: u32 = 100;
/// 单次运行的超时（分钟）：前端投递器到点中止这一轮并以 `THREAD_SCHEDULE_RUN_TIMEOUT` 结算。
pub const THREAD_SCHEDULE_RUN_TIMEOUT_MINUTES: i64 = 30;
/// 认领租约 = 运行超时 + 这么多分钟的余量；租约过期仍未结算（窗口重载 / 崩溃）的记录由 tick
/// 记 failed + `THREAD_SCHEDULE_RUN_INTERRUPTED`，不重跑。
pub const THREAD_SCHEDULE_CLAIM_LEASE_GRACE_MINUTES: i64 = 5;
/// 结算时 `summary` 最多保留的字符数（按 Unicode 标量截断）。
pub const THREAD_SCHEDULE_RUN_SUMMARY_MAX_CHARS: usize = 1000;
/// 本机时区名取不到或 chrono-tz 不认识时的兜底时区。
pub const THREAD_SCHEDULE_FALLBACK_TIMEZONE: &str = "UTC";

/// 夏令时规则一（空洞）：墙钟时刻在拨快的那段里不存在时，顺延到拨快后的第一个有效时刻；
/// 按这个步长（分钟）逐步向后探测，最多探这么久（覆盖整天跳过的历史调整）。
pub const DST_GAP_SHIFT_STEP_MINUTES: i64 = 1;
pub const DST_GAP_MAX_SHIFT_MINUTES: i64 = 26 * 60;
/// 夏令时规则二（重叠）：墙钟时刻在拨慢的那段里出现两次时取较早一次（`false` 则取较晚一次）。
pub const DST_OVERLAP_TAKE_EARLIER: bool = true;

/// 日历规则向后搜索的范围：按天（daily / weekly / hourly）、按月（monthly）、按年（yearly）。
pub const CALENDAR_SEARCH_DAYS: i64 = 16;
pub const CALENDAR_SEARCH_MONTHS: u32 = 15;
pub const CALENDAR_SEARCH_YEARS: i32 = 3;

/// 时间换算常量（避免在逻辑里散写 60 / 1000 / 24）。
pub const MS_PER_SECOND: i64 = 1000;
pub const MS_PER_MINUTE: i64 = 60 * MS_PER_SECOND;
pub const MS_PER_HOUR: i64 = 60 * MS_PER_MINUTE;
pub const MS_PER_DAY: i64 = 24 * MS_PER_HOUR;
pub const MINUTES_PER_DAY: u32 = 24 * 60;
pub const HOURS_PER_DAY: u32 = 24;
pub const MONTHS_PER_YEAR: u32 = 12;

#[cfg(test)]
mod tests {
    use super::*;

    /// 锁值：与 sidecar `schedule_constants.py`、方案 §2 与用户 11-11 口径一致，改动须过评审。
    #[test]
    fn thread_schedule_constants_lock_values() {
        assert_eq!(THREAD_SCHEDULE_MAX_PER_THREAD, 10);
        assert_eq!(THREAD_SCHEDULE_MAX_PER_USER, 50);
        assert_eq!(THREAD_SCHEDULE_ONCE_MAX_AHEAD_YEARS, 15);
        assert_eq!(THREAD_SCHEDULE_MIN_INTERVAL_MINUTES, 1);
        assert_eq!(THREAD_SCHEDULE_HIGH_FREQUENCY_WARN_MINUTES, 15);
        assert_eq!(THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS, 7);
        assert_eq!(THREAD_SCHEDULE_JITTER_MAX_SECONDS, 120);
        assert_eq!(THREAD_SCHEDULE_DELAYED_THRESHOLD_SECONDS, 300);
        assert_eq!(THREAD_SCHEDULE_PROMPT_MAX_CHARS, 2000);
        assert_eq!(THREAD_SCHEDULE_TITLE_MAX_CHARS, 40);
        assert_eq!(THREAD_SCHEDULE_RUN_RETENTION_MAX_ROWS, 200);
        assert_eq!(THREAD_SCHEDULE_RUN_RETENTION_DAYS, 90);
        assert_eq!(THREAD_SCHEDULE_NEXT_RUNS_COUNT, 3);
        assert_eq!(THREAD_SCHEDULE_YEARS_HINT_MIN_YEARS, 1);
        assert_eq!(THREAD_SCHEDULE_RUN_TIMEOUT_MINUTES, 30);
        assert_eq!(THREAD_SCHEDULE_CLAIM_LEASE_GRACE_MINUTES, 5);
        assert_eq!(THREAD_SCHEDULE_RUN_SUMMARY_MAX_CHARS, 1000);
        assert_eq!(
            (
                THREAD_SCHEDULE_HOURLY_MIN_EVERY_HOURS,
                THREAD_SCHEDULE_HOURLY_MAX_EVERY_HOURS,
                THREAD_SCHEDULE_HOURLY_DEFAULT_EVERY_HOURS
            ),
            (1, 23, 1)
        );
        assert_eq!(MS_PER_DAY, 86_400_000);
        assert_eq!(MINUTES_PER_DAY, 1440);
    }
}
