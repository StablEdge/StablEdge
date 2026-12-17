/**
 * 对话定时（前端）的取值与常量单点。取值与宿主 `src-tauri/src/task_sched/thread/{vocab,constants,codes}.rs`、
 * sidecar `unattended_policy.py` / `schedule_constants.py` 同值；DTO 里这些字段是 `string`，由
 * `scheduleGuards.ts` 收窄。定时轮的来源标记 `SYSTEM_ORIGIN_SCHEDULED_TASK` 只在
 * `features/chat/system-turn/constants.ts` 里声明一份。任务中心页的常量在 `inbox/constants.ts`。
 */
import type { RemotePermission, RunOutcome } from "../../generated/commands";

/** 一次定时运行的上限（宿主 `THREAD_SCHEDULE_RUN_TIMEOUT` 同值）：到点中止本轮并记失败。 */
export const SCHEDULE_RUN_TIMEOUT_MS = 30 * 60_000;
/** 确认卡与提示条预览的「接下来几次」条数（sidecar 最多给 3 次）。 */
export const SCHEDULE_PREVIEW_RUNS = 3;
/** 宿主「错过多久内补跑」的缺省天数（确认卡缺 `missed_max_age_days` 时用）。 */
export const SCHEDULE_MISSED_MAX_AGE_DAYS = 7;
/** 结算摘要（本轮最后一段回复）的长度上限，超出截断。 */
export const SCHEDULE_SUMMARY_MAX_CHARS = 500;
/** 认领后对话一直忙的持有上限（短于宿主 35 分钟认领租约）：超过就 released 放回队列。 */
export const SCHEDULE_CLAIM_HOLD_MAX_MS = 30 * 60_000;

/** 去处：投递回登记所在的对话 / 每次新建一个对话（宿主认领时建）。 */
export const SCHEDULE_TARGET = {
  ORIGIN_THREAD: "origin_thread",
  NEW_THREAD: "new_thread",
} as const;
export type ScheduleTarget = (typeof SCHEDULE_TARGET)[keyof typeof SCHEDULE_TARGET];

/** 无人值守权限档（三档原值，缺省只读）。 */
export const SCHEDULE_PROFILES: readonly RemotePermission[] = [
  "read-only",
  "workspace-write",
  "full",
];
export const SCHEDULE_DEFAULT_PROFILE: RemotePermission = "read-only";

/** 定时项状态。 */
export const SCHEDULE_STATUS = {
  ACTIVE: "active",
  PAUSED: "paused",
  CANCELLED: "cancelled",
} as const;
export type ScheduleStatus = (typeof SCHEDULE_STATUS)[keyof typeof SCHEDULE_STATUS];

/** 运行记录状态（宿主闭集）。 */
export const RUN_STATUS = {
  QUEUED: "queued",
  CLAIMED: "claimed",
  RUNNING: "running",
  SUCCEEDED: "succeeded",
  FAILED: "failed",
  NEEDS_ATTENTION: "needs_attention",
  SKIPPED: "skipped",
  CANCELLED: "cancelled",
} as const;
export type RunStatus = (typeof RUN_STATUS)[keyof typeof RUN_STATUS];

/** `thread_schedule_settle` 的结局。 */
export const RUN_OUTCOME = {
  SUCCEEDED: "succeeded",
  FAILED: "failed",
  NEEDS_ATTENTION: "needs_attention",
  CANCELLED: "cancelled",
  RELEASED: "released",
} as const satisfies Record<string, RunOutcome>;

/** 结算失败时前端给的错误码：超过运行上限被中止 / 认领后没能发出这一轮。 */
export const SCHEDULE_ERROR_CODE = {
  RUN_TIMEOUT: "THREAD_SCHEDULE_RUN_TIMEOUT",
  RUN_INTERRUPTED: "THREAD_SCHEDULE_RUN_INTERRUPTED",
  /** 认领时原对话已删除（宿主报错码）。 */
  TARGET_MISSING: "THREAD_SCHEDULE_TARGET_MISSING",
  /** 发送时宿主查到这条运行不归本进程认领：丢掉本地认领，不结算。 */
  RUN_NOT_CLAIMED: "THREAD_SCHEDULE_RUN_NOT_CLAIMED",
} as const;
/** 投递诊断日志（host.log）的字段名：同一条运行按 `run_id` 能查到每一次。 */
export const SCHEDULE_LOG_FIELD = {
  SCHEDULE_ID: "schedule_id",
  RUN_ID: "run_id",
  THREAD_ID: "thread_id",
  ERROR_CODE: "error_code",
} as const;

/** 无人值守轮里被拦下的硬例外回执：tool_result 正文 `Error: [CODE] kind=<kind> ...`。 */
export const UNATTENDED_HARD_EXCEPTION_BLOCKED = "UNATTENDED_HARD_EXCEPTION_BLOCKED";
export const HARD_EXCEPTION_RECEIPT_PATTERN = new RegExp(
  `\\[${UNATTENDED_HARD_EXCEPTION_BLOCKED}\\]\\s*kind=([a-z_]+)`,
  "g",
);
/** 硬例外 kind 闭集（sidecar `schedule_card.HARD_EXCEPTIONS`，含 `unattended_policy` 回执的 kind）。 */
export const HARD_EXCEPTION_KIND = {
  KNOWLEDGE_WRITE: "knowledge_write",
  RULE_PROPOSAL: "rule_proposal",
  INSTALL: "install",
  BROWSER_LOGIN_SHARING: "browser_login_sharing",
  FOCUS_HIGH_RISK_SHELL: "focus_high_risk_shell",
  MEMORY_WRITE: "memory_write",
} as const;

/** sidecar 登记定时项的工具名，也是确认事件的 `kind`（确认卡按它分派）。 */
export const SCHEDULE_CREATE_TOOL = "schedule_create";
/** 确认卡元数据的版本；对不上时退回通用审批卡。 */
export const SCHEDULE_CARD_VERSION = 1;
/** 卡上可改、经审批 `edits` 回写的字段（sidecar `approval_edits` 白名单同名）。 */
export const SCHEDULE_EDIT_FIELD = {
  PROFILE: "permission_profile",
  TARGET: "target",
} as const;
export type ScheduleEditField = (typeof SCHEDULE_EDIT_FIELD)[keyof typeof SCHEDULE_EDIT_FIELD];

/**
 * 规则简述（定时行、确认卡、任务中心共用 `scheduleFormat.ruleSummaryLabel`）的文案都在 `tasks`
 * namespace：宿主给的 `thread_schedule.rule.*` 与星期分隔 `threadSchedule.weekday.separator`。
 */
export const SCHEDULE_RULE_I18N_NS = "tasks";
/** 星期之间的分隔文案 key（`tasks` namespace）。 */
export const RULE_WEEKDAY_SEPARATOR_KEY = "threadSchedule.weekday.separator";
/** 规则简述参数名（宿主 `vocab::SUMMARY_PARAM_*`）；`at` 是前端把 `at_ms` 换成本地时刻后的参数。 */
export const RULE_PARAM = {
  MINUTE: "minute",
  DAYS: "days",
  AT_MS: "at_ms",
  AT: "at",
  TIME: "time",
} as const;
/** 每周规则 `days` 参数里的分隔符（宿主 `EXPR_LIST_SEPARATOR`）。 */
export const RULE_DAYS_SEPARATOR = ",";
/** 分钟补零到两位。 */
export const MINUTE_PAD_LENGTH = 2;
/** 规则参数里星期的英文缩写（另一种写法是 ISO 星期号）→ ISO 星期号。 */
export const WEEKDAY_NAME_ISO: Readonly<Record<string, number>> = {
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
  sun: 7,
};

/**
 * 定时轮用户段展示正文的头：`⏰ <标题>[ ⏳]` + 空行 + 要做的事。模型拿到的是 `content`
 * （要做的事原文），展示正文只给聊天流里的提示条解析，`⏳` 表示「延迟执行」（错过后补跑）。
 */
export const SCHEDULE_NOTICE_PREFIX = "⏰ ";
export const SCHEDULE_DELAYED_MARK = " ⏳";
export const SCHEDULE_NOTICE_SEPARATOR = "\n\n";

/** 分钟 / 小时 / 天的毫秒数（相对时间换算）。 */
export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
