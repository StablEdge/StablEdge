//! 对话定时的取值词表（落库值 / 跨进程协议值）。前端 `src/features/thread-schedule/` 与 sidecar
//! `schedule_constants.py` 镜像同值；DTO 里这些字段导出为 `string`，由前端守卫收窄。
//! 文档：`docs/security-gateway.md` §2.5.1d-3、`docs/events.md` §2.53 / §2.54。

/// `target` 缺省：投递回登记所在的对话。
pub const TARGET_ORIGIN_THREAD: &str = "origin_thread";
/// `target`：每次运行在 `workspace_id` 下新建一个可见对话。
pub const TARGET_NEW_THREAD: &str = "new_thread";
pub const TARGETS: [&str; 2] = [TARGET_ORIGIN_THREAD, TARGET_NEW_THREAD];

/// `permission_profile` 缺省：取 sidecar `unattended_policy.py` 三档原值中最低的一档。
pub const PROFILE_READ_ONLY: &str = "read-only";
pub const PROFILE_WORKSPACE_WRITE: &str = "workspace-write";
pub const PROFILE_FULL: &str = "full";
pub const PROFILES: [&str; 3] = [PROFILE_READ_ONLY, PROFILE_WORKSPACE_WRITE, PROFILE_FULL];

/// `/secure/schedule/list` 的 `scope` 缺省：只看调用对话名下。
pub const LIST_SCOPE_THREAD: &str = "thread";
/// `/secure/schedule/list` 的 `scope`：本账号全部定时项。
pub const LIST_SCOPE_ALL: &str = "all";

/// `rule_kind`：单次 / 固定间隔（分钟）/ 日历规则（expr 为 `HH:MM` 或带下方前缀）。
pub const RULE_KIND_ONCE: &str = "once";
pub const RULE_KIND_INTERVAL: &str = "interval";
pub const RULE_KIND_DAILY: &str = "daily";

/// `rule_expr` 前缀：相对单次存 UTC 毫秒，绝对单次存本地墙钟（配 IANA `timezone`）。
pub const EXPR_PREFIX_INSTANT: &str = "instant:";
pub const EXPR_PREFIX_AT: &str = "at:";
/// `at:` 之后的墙钟格式。
pub const AT_WALL_CLOCK_FORMAT: &str = "%Y-%m-%dT%H:%M";
/// daily 规则的扩展前缀：`hourly:<N>@<MM>`、`weekly:<ISO 星期升序>@HH:MM`、
/// `monthly:<D>@0@HH:MM`（与任务中心同格式，见 `task_sched::monthly`）、`yearly:MM-DD@HH:MM`。
pub const EXPR_PREFIX_HOURLY: &str = "hourly:";
pub const EXPR_PREFIX_WEEKLY: &str = "weekly:";
pub const EXPR_PREFIX_YEARLY: &str = "yearly:";
/// expr 内各段分隔符：段间 `@`、星期间 `,`、月日间 `-`、时分间 `:`。
pub const EXPR_FIELD_SEPARATOR: char = '@';
pub const EXPR_LIST_SEPARATOR: char = ',';
pub const EXPR_MONTH_DAY_SEPARATOR: char = '-';
pub const EXPR_TIME_SEPARATOR: char = ':';

/// `when.weekly.days` 的取值，下标 + 1 即 ISO 星期号（1 = 周一 … 7 = 周日）。
pub const WEEKDAY_NAMES: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/// 主键前缀：定时项 `ts_<uuid>`、运行记录 `tsr_<uuid>`（uuid 取 simple 形式）。
pub const SCHEDULE_ID_PREFIX: &str = "ts_";
pub const RUN_ID_PREFIX: &str = "tsr_";

/// `thread_schedule.status`（单次跑完直接删行，没有 completed / expired 状态）。
pub const SCHEDULE_STATUS_ACTIVE: &str = "active";
pub const SCHEDULE_STATUS_PAUSED: &str = "paused";
pub const SCHEDULE_STATUS_CANCELLED: &str = "cancelled";

/// `thread_schedule_run.status`。
pub const RUN_STATUS_QUEUED: &str = "queued";
pub const RUN_STATUS_CLAIMED: &str = "claimed";
pub const RUN_STATUS_RUNNING: &str = "running";
pub const RUN_STATUS_SUCCEEDED: &str = "succeeded";
pub const RUN_STATUS_FAILED: &str = "failed";
pub const RUN_STATUS_NEEDS_ATTENTION: &str = "needs_attention";
pub const RUN_STATUS_SKIPPED: &str = "skipped";
pub const RUN_STATUS_CANCELLED: &str = "cancelled";
/// 终态（保留策略只清这些）。
pub const RUN_TERMINAL_STATUSES: [&str; 5] = [
    RUN_STATUS_SUCCEEDED,
    RUN_STATUS_FAILED,
    RUN_STATUS_NEEDS_ATTENTION,
    RUN_STATUS_SKIPPED,
    RUN_STATUS_CANCELLED,
];

/// `thread_schedule_changed.reason`。
pub const CHANGE_CREATED: &str = "created";
pub const CHANGE_CANCELLED: &str = "cancelled";
pub const CHANGE_COMPLETED: &str = "completed";
pub const CHANGE_PAUSED: &str = "paused";
pub const CHANGE_RESUMED: &str = "resumed";
pub const CHANGE_UPDATED: &str = "updated";
/// 用户在「对话定时」页删除（定时项连同它名下已结束的运行记录一起删掉）。
pub const CHANGE_DELETED: &str = "deleted";

/// `RuleSummary.key`：前端 i18n 键（参数见 `RuleSummary.params`，键名同下方 `SUMMARY_PARAM_*`）。
pub const SUMMARY_ONCE: &str = "thread_schedule.rule.once";
pub const SUMMARY_INTERVAL: &str = "thread_schedule.rule.interval";
pub const SUMMARY_HOURLY: &str = "thread_schedule.rule.hourly";
pub const SUMMARY_DAILY: &str = "thread_schedule.rule.daily";
pub const SUMMARY_WEEKLY: &str = "thread_schedule.rule.weekly";
pub const SUMMARY_MONTHLY: &str = "thread_schedule.rule.monthly";
pub const SUMMARY_YEARLY: &str = "thread_schedule.rule.yearly";
/// 参数：`minutes`（interval）、`hours` / `minute`（hourly）、`time`（HH:MM）、
/// `days`（weekly，ISO 星期号逗号串）、`day`（monthly / yearly）、`month`（yearly）、`at_ms`（once）。
pub const SUMMARY_PARAM_MINUTES: &str = "minutes";
pub const SUMMARY_PARAM_HOURS: &str = "hours";
pub const SUMMARY_PARAM_MINUTE: &str = "minute";
pub const SUMMARY_PARAM_TIME: &str = "time";
pub const SUMMARY_PARAM_DAYS: &str = "days";
pub const SUMMARY_PARAM_DAY: &str = "day";
pub const SUMMARY_PARAM_MONTH: &str = "month";
pub const SUMMARY_PARAM_AT_MS: &str = "at_ms";
