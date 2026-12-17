//! 对话定时错误码，登记见 `docs/error-codes.md` §9.12；sidecar `schedule_constants.py` 同值。

/// `when` 不是六种形态之一，或字段非法（时刻、星期、日期、时区名、N 超范围）。
pub const SCHEDULE_RULE_INVALID: &str = "SCHEDULE_RULE_INVALID";
/// 单次任务的时刻不晚于现在。
pub const SCHEDULE_IN_PAST: &str = "SCHEDULE_IN_PAST";
/// 单次任务超过登记时本地日期加 `THREAD_SCHEDULE_ONCE_MAX_AHEAD_YEARS` 年。
pub const SCHEDULE_TOO_FAR: &str = "SCHEDULE_TOO_FAR";
/// 重复间隔小于 `THREAD_SCHEDULE_MIN_INTERVAL_MINUTES`。
pub const SCHEDULE_INTERVAL_TOO_SHORT: &str = "SCHEDULE_INTERVAL_TOO_SHORT";
/// 本对话活跃定时项已满 `THREAD_SCHEDULE_MAX_PER_THREAD`。
pub const SCHEDULE_LIMIT_THREAD: &str = "SCHEDULE_LIMIT_THREAD";
/// 全局活跃定时项已满 `THREAD_SCHEDULE_MAX_PER_USER`。
pub const SCHEDULE_LIMIT_USER: &str = "SCHEDULE_LIMIT_USER";
/// 定时项 / 运行记录不存在（暂停 / 恢复已取消的项同样）；模型删除别的对话名下的项也返回它。
pub const SCHEDULE_NOT_FOUND: &str = "SCHEDULE_NOT_FOUND";
/// 用户在确认卡上拒绝（sidecar 产生，宿主只登记同值）。
pub const SCHEDULE_DECLINED: &str = "SCHEDULE_DECLINED";
/// 无人值守轮里调用 `schedule_create`（防止定时任务自我繁殖）。
pub const SCHEDULE_UNATTENDED_FORBIDDEN: &str = "SCHEDULE_UNATTENDED_FORBIDDEN";
/// 入参不合规：标题 / prompt 为空或超长、`target` / `permission_profile` / `scope` 取值不对。
pub const SCHEDULE_ARGUMENT_INVALID: &str = "SCHEDULE_ARGUMENT_INVALID";
/// 读写 user.db 失败（可重试）。
pub const SCHEDULE_STORE_FAILED: &str = "SCHEDULE_STORE_FAILED";
/// 网关 401：sidecar token 不匹配（`/secure/schedule/*`）。
pub const SCHEDULE_SCOPE_DENIED: &str = "SCHEDULE_SCOPE_DENIED";
/// 单次运行超过 `THREAD_SCHEDULE_RUN_TIMEOUT_MINUTES`，前端中止后 settle 时带上。
pub const THREAD_SCHEDULE_RUN_TIMEOUT: &str = "THREAD_SCHEDULE_RUN_TIMEOUT";
/// 上次进程退出时 run 仍在 claimed / running，或认领租约过期仍未结算；tick 记 failed，不重跑。
pub const THREAD_SCHEDULE_RUN_INTERRUPTED: &str = "THREAD_SCHEDULE_RUN_INTERRUPTED";
/// 投递目标对话已不存在（原对话被删，或新对话没建成）。
pub const THREAD_SCHEDULE_TARGET_MISSING: &str = "THREAD_SCHEDULE_TARGET_MISSING";
/// 调用方没有持有这条运行的认领：带 `schedule_run_id` 发轮时运行不在 claimed、租约不归本进程或
/// 执行对话对不上；结算时运行还在 queued（认领已被回收）。
pub const THREAD_SCHEDULE_RUN_NOT_CLAIMED: &str = "THREAD_SCHEDULE_RUN_NOT_CLAIMED";
/// 结算结局与当前状态不相容：claimed（还没发出）报 succeeded / needs_attention，或 running
/// （已发出）报 released。
pub const THREAD_SCHEDULE_RUN_TRANSITION_INVALID: &str = "THREAD_SCHEDULE_RUN_TRANSITION_INVALID";
/// 无人值守轮里被拦下的硬例外（sidecar 工具结果里返回，附 kind）；宿主只登记同值。
pub const UNATTENDED_HARD_EXCEPTION_BLOCKED: &str = "UNATTENDED_HARD_EXCEPTION_BLOCKED";

/// 全部登记码：`ScheduleError` 只能携带这里的码（构造时断言），单测对拍 `docs/error-codes.md`。
pub const ALL: &[&str] = &[
    SCHEDULE_RULE_INVALID,
    SCHEDULE_IN_PAST,
    SCHEDULE_TOO_FAR,
    SCHEDULE_INTERVAL_TOO_SHORT,
    SCHEDULE_LIMIT_THREAD,
    SCHEDULE_LIMIT_USER,
    SCHEDULE_NOT_FOUND,
    SCHEDULE_DECLINED,
    SCHEDULE_UNATTENDED_FORBIDDEN,
    SCHEDULE_ARGUMENT_INVALID,
    SCHEDULE_STORE_FAILED,
    SCHEDULE_SCOPE_DENIED,
    THREAD_SCHEDULE_RUN_TIMEOUT,
    THREAD_SCHEDULE_RUN_INTERRUPTED,
    THREAD_SCHEDULE_TARGET_MISSING,
    THREAD_SCHEDULE_RUN_NOT_CLAIMED,
    THREAD_SCHEDULE_RUN_TRANSITION_INVALID,
    UNATTENDED_HARD_EXCEPTION_BLOCKED,
];

/// 跟着 [`ALL`] 改：新增 / 删除码时同步 `docs/error-codes.md` §9.12。
#[cfg(test)]
mod tests {
    const ERROR_CODES_DOC: &str = include_str!("../../../../docs/error-codes.md");

    #[test]
    fn thread_schedule_codes_are_unique_and_documented() {
        let unique: std::collections::BTreeSet<_> = super::ALL.iter().collect();
        assert_eq!(unique.len(), super::ALL.len());
        for code in super::ALL {
            assert!(ERROR_CODES_DOC.contains(&format!("`{code}`")), "{code}");
        }
    }
}
