/** 任务详情「执行进度」（Q175 ③b）的常量。 */
import type { IssueStepStatusView } from "../../../platform/issueProgressCommands";

export const MINUTE_MS = 60_000;
/** 不到这么多分钟显示「刚刚」。 */
export const JUST_NOW_MINUTES = 1;
/**
 * 兜底轮询间隔。计划变化主要靠事件驱动：负责对话的 `agent_stream` 里出现 `todo_update` 帧、
 * 或该对话的 `agent_thread_idle`；轮询只防漏事件（如窗口刚打开前已经变过），所以可以放长。
 */
export const PROGRESS_FALLBACK_MS = 120_000;
/** 读失败后的退避：每失败一次间隔乘以这个倍数，封顶到上限；成功一次回到兜底间隔。 */
export const PROGRESS_BACKOFF_FACTOR = 2;
export const PROGRESS_BACKOFF_MAX_MS = 600_000;
/**
 * 收到事件后等多久再读：前端流式期间按 `STREAM_SAVE_INTERVAL_MS`（2s）节流落盘，宿主读的是
 * 落盘后的段，等过一个节流窗口再读才拿得到新清单。连续事件在这段时间里合并成一次读取。
 */
export const PROGRESS_EVENT_SETTLE_EXTRA_MS = 500;
/** 进度条满格的百分数。 */
export const PROGRESS_FULL_PERCENT = 100;

/** 每种步骤状态的圆点与文字样式（照 v3 `.step.done / .run / .wait`）。 */
export const STEP_DOT_CLASS: Readonly<Record<IssueStepStatusView, string>> = {
  completed: "bg-success-soft text-success",
  in_progress: "border-2 border-brand border-t-transparent animate-spin reduce-motion:animate-none",
  pending: "border border-dashed border-line-strong",
};
export const STEP_TEXT_CLASS: Readonly<Record<IssueStepStatusView, string>> = {
  completed: "text-fg-secondary",
  in_progress: "text-fg",
  pending: "text-fg-subtle",
};
export const STEP_ROW_CLASS = "flex min-h-7 items-center gap-2.5 text-caption";
export const STEP_DOT_BASE_CLASS = "flex h-4 w-4 shrink-0 items-center justify-center rounded-full";
export const STEP_CHECK_ICON_SIZE = 10;

/** 详情左下角的步骤条（详情稿 v13）：一行横向节点，完整步骤列表点箭头在上方展开。 */
export const PROGRESS_KEY = {
  expand: "issues.progress.expand",
  collapse: "issues.progress.collapse",
  lastActivity: "issues.progress.lastActivity",
} as const;
export const PROGRESS_STRIP_CLASS = "shrink-0 border-t border-line";
export const PROGRESS_ROW_CLASS = "flex h-14 items-center gap-1 pl-6 pr-3";
export const PROGRESS_LIST_CLASS = "max-h-48 overflow-y-auto border-b border-line px-6 pb-2 pt-3";
export const PROGRESS_COUNT_CLASS = "mr-2 shrink-0 tabular-nums text-caption text-fg-muted";
export const PROGRESS_IDLE_CLASS = "min-w-0 flex-1 truncate text-caption text-fg-muted";
/** 节点之间用一段线连起来，前一步做完的线是绿色；放不下时裁掉尾部，完整步骤看展开的列表。 */
export const STEPPER_CLASS = "mr-3 flex min-w-0 flex-1 items-center overflow-hidden";
export const STEPPER_NODE_CLASS = "flex min-w-0 items-center gap-2";
export const STEPPER_LINK_CLASS = "ml-2 h-0.5 min-w-2 flex-1 rounded-full";
export const STEPPER_LINK_DONE_CLASS = "bg-success";
export const STEPPER_LINK_TODO_CLASS = "bg-surface-active";
export const STEPPER_LABEL_CLASS = "max-w-[17.5rem] shrink-0 truncate text-caption text-fg";
