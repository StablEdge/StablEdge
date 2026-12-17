import type {
  IssueRecord,
  IssueStatus,
  Outcome,
  ReviewerKind,
  Tier,
} from "../../generated/commands";
import type { StatusTagTone } from "../../shared/ui/StatusTag";

/** 等投递轮用户段落盘的上限；须短于宿主的认领租约（120s），超时才赶在租约过期前释放。 */
export const ISSUE_SAVE_TIMEOUT_MS = 90_000;
/**
 * 对话正忙时的兜底间隔：收到宿主 `agent_thread_idle` 或忙转闲时都会立即唤起，这里只是轮询兜底。
 * 前端忙时不认领、不限次数。
 */
export const ISSUE_BUSY_RETRY_MS = 3_000;
/**
 * Host 上该对话仍有活动流（前端已空闲、Host 还在收尾，或发送撞上 `AGENT_THREAD_STREAM_ACTIVE`）时的
 * 兜底间隔；同样收到 `agent_thread_idle` 就立即重投。认领前判到忙不认领、不限次数。
 */
export const ISSUE_STREAM_ACTIVE_RETRY_MS = 3_000;
/**
 * 认领后发送撞上活动流时，持有同一认领重发的最多等待次数（上一次已被拒、没有发出，重发不会投两次）。
 * 用尽才结算为失败。预算须远小于认领租约：等待合计（6 × 3s = 18s）不到租约的一半，且加上最后一次
 * 发送的落盘超时（90s）仍短于租约（120s），结算赶在租约过期之前（`constants.test.ts` 断言）。
 */
export const ISSUE_STREAM_ACTIVE_MAX_ATTEMPTS = 6;
/** 宿主的投递认领租约，与 Rust `issues/constants.rs::DELIVERY_CLAIM_LEASE_MS` 一致；只用于校验上面的预算。 */
export const ISSUE_CLAIM_LEASE_MS = 120_000;
/** 结算遇到瞬时错误时的重试次数与间隔。 */
export const ISSUE_SETTLE_RETRIES = 1;
export const ISSUE_SETTLE_RETRY_MS = 1_000;
/** 连续出错上限：超过就停，等下一次事件或忙转闲再来。宿主自己的退避另算。 */
export const ISSUE_MAX_CONSECUTIVE_ERRORS = 3;
export const ISSUE_ERROR_RETRY_MS = 3_000;
/** 宿主给的 `retryAt` 太近时至少等这么久，免得空转。 */
export const ISSUE_MIN_RETRY_DELAY_MS = 500;

/** i18n 所在 namespace 与 key 前缀。 */
export const ISSUE_I18N_NS = "pages";
export const ISSUE_I18N_PREFIX = "issues";

/** 一级页面的分组：要我处理的 / 我派出去的 / 已完成。 */
export const ISSUE_GROUPS = ["needsMe", "dispatched", "ended"] as const;
export type IssueGroup = (typeof ISSUE_GROUPS)[number];

/** 「需要我处理」的四类派生状态（与宿主 `IssueStatus::needs_me` 一致）。 */
export const NEEDS_ME_STATUSES: readonly IssueStatus[] = [
  "delivery_failed",
  "awaiting_answer",
  "awaiting_review",
  "stuck",
];

export const STATUS_TONE: Record<IssueStatus, StatusTagTone> = {
  delivery_failed: "bad",
  awaiting_answer: "wait",
  awaiting_review: "wait",
  stuck: "bad",
  awaiting_agent_review: "run",
  queued: "off",
  running: "run",
  idle: "off",
  ended: "ok",
};

/** 本人结束任务时可选的结论（停止另有按钮，合并只由验收流程产生）。 */
export const CLOSE_OUTCOMES: readonly Outcome[] = ["completed", "closed", "dropped"];

/** 新建任务的默认验收人与优先级。 */
export const DEFAULT_REVIEWER: ReviewerKind = "human";
export const DEFAULT_PRIORITY = 0;

/** 档位下拉里永远不出现的档位（宿主也拒绝签发）。 */
export const NEVER_OFFERED_TIERS: readonly Tier[] = ["production"];

/** 新建任务时负责人的三种选法：自己做 / 派给已有会话 / 新开一条会话。 */
export const ASSIGNEE_CHOICES = ["newThread", "existingThread", "self"] as const;
export type AssigneeChoice = (typeof ASSIGNEE_CHOICES)[number];
export const DEFAULT_ASSIGNEE_CHOICE: AssigneeChoice = "newThread";
/** 验收人：本人 / 另一个会话的 Agent。 */
export const REVIEWER_CHOICES: readonly ReviewerKind[] = ["human", "agent"];

/** 「待接入」页仍是左列表右详情，左栏宽度。 */
export const ISSUE_LIST_WIDTH_CLASS = "w-80";
/** 详情里历史的最多显示条数（宿主一次最多给 200 条）。 */
export const ISSUE_HISTORY_VISIBLE = 50;

/** 相对时间档位：日历日差（本地时区）。明天 = 1；1 < 差 < 7 写「N 天后」，≥ 7 写日期。 */
export const DAY_MS = 86_400_000;
export const DUE_TOMORROW_DAYS = 1;
export const DUE_RELATIVE_MAX_DAYS = 7;
export const ISSUE_TIME_YESTERDAY_DAYS = 1;
export const ISSUE_TIME_PAD = 2;
/** 列表里相对时间的刷新间隔。 */
export const ISSUE_NOW_REFRESH_MS = 60_000;

/** 优先级图标：0 横线（无），1~3 信号条格数（低/中/高），高档整体用暖红色。存储值 0~3 不变。 */
export type PriorityGlyph = { kind: "none" } | { kind: "bars"; filled: number; high: boolean };
export const PRIORITY_GLYPH: Readonly<Record<number, PriorityGlyph>> = {
  0: { kind: "none" },
  1: { kind: "bars", filled: 1, high: false },
  2: { kind: "bars", filled: 2, high: false },
  3: { kind: "bars", filled: 3, high: true },
};
export const PRIORITY_BAR_COUNT = 3;

/** 状态图标形状与颜色：灰阶为主，只有待验收用主题色、卡住用红色。 */
export type StatusGlyphShape = "todo" | "half" | "blocked" | "done";
export const STATUS_GLYPH: Readonly<
  Record<IssueStatus, { shape: StatusGlyphShape; colorClass: string }>
> = {
  delivery_failed: { shape: "blocked", colorClass: "text-fg-muted" },
  awaiting_answer: { shape: "half", colorClass: "text-fg-secondary" },
  awaiting_review: { shape: "half", colorClass: "text-brand" },
  stuck: { shape: "blocked", colorClass: "text-danger" },
  awaiting_agent_review: { shape: "half", colorClass: "text-fg-muted" },
  queued: { shape: "todo", colorClass: "text-fg-muted" },
  running: { shape: "half", colorClass: "text-fg-secondary" },
  idle: { shape: "todo", colorClass: "text-fg-subtle" },
  ended: { shape: "done", colorClass: "text-fg-subtle" },
};

/** 详情属性悬停提示里的完整时间（到分钟）。 */
export const ISSUE_DETAIL_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
};

/** 详情弹窗尺寸（样式稿 1100×780，按 rem 写以跟随字号），窄窗口按视口比例收缩。 */
export const ISSUE_DETAIL_MODAL_WIDTH_CLASS = "w-[min(68.75rem,92vw)]";
export const ISSUE_DETAIL_MODAL_HEIGHT_CLASS = "h-[min(48.75rem,88vh)]";
/** 详情弹窗里切换上一条 / 下一条的按键。 */
export const ISSUE_NAV_KEYS = { prev: "ArrowUp", next: "ArrowDown" } as const;
/** 详情右侧属性栏宽度。 */
export const ISSUE_DETAIL_SIDE_WIDTH_CLASS = "w-72";

/** 紧急 / 普通两种强调色。 */
export const ISSUE_URGENT_TEXT_CLASS = "text-danger";
export const ISSUE_NORMAL_TEXT_CLASS = "text-fg-muted";

/** 选中文字 / 系统提醒预填标题时最多取的字数（宿主上限见 `issue_policy_get.titleMaxChars`）。 */
export const ISSUE_DRAFT_TITLE_CHARS = 60;
/** 系统提醒转来的任务，关联值 = 前缀 + 提醒 id（与宿主 `ISSUE_REMINDER_LINK_PREFIX` 一致）。 */
export const ISSUE_REMINDER_LINK_PREFIX = "system-reminder:";

export type IssueField = keyof Pick<IssueRecord, "title" | "description" | "acceptance">;
