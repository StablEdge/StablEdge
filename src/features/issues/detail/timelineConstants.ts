/**
 * 详情时间线（待办历史 F2，界面稿 3）的常量：时间线直接放在正文里，不再藏在标题栏的「变更历史」按钮里。
 * 历史种类同宿主 `issues::history_kind`。
 */
import type { Outcome } from "../../../generated/commands";
import { ISSUE_HISTORY_VISIBLE } from "../constants";

/** 全部 / 只看状态。 */
export const TIMELINE_MODES = ["all", "status"] as const;
export type TimelineMode = (typeof TIMELINE_MODES)[number];

/** 先显示最近这么多条，「查看更早的」一次再加这么多。 */
export const TIMELINE_PAGE = ISSUE_HISTORY_VISIBLE;
/** 正文超过这么多字（或有换行）时先折成两行，点「展开」看全文。 */
export const TIMELINE_FOLD_CHARS = 90;
export const TIMELINE_LINE_BREAK = "\n";

/** 过程记录：只看状态时藏起来，全部里字更小更淡。 */
export const PROCESS_HISTORY_KINDS: ReadonlySet<string> = new Set([
  "note",
  "question",
  "answer",
  "supplement",
  "host_restarted",
  "thread_deleted",
  "policy_changed",
  "linked",
  "external_comment",
  "external_edited",
  "external_overridden",
  "writeback_sent",
  "writeback_skipped",
]);
/** 「进展」：Agent 写的是执行过程，同事派任务写的是对方状态（正文开头是状态名）。 */
export const STATUS_HISTORY_KIND = "status";
/** 宿主自己记的条目（同宿主 `HISTORY_ACTOR_HOST`）。 */
export const HOST_ACTOR = "host";
/** 同事状态正文里状态名后面的分隔，同宿主 `colleague::remote::history_text`。 */
export const COLLEAGUE_STATUS_SEPARATOR = "：";

export type TimelineTone = "success" | "info" | "warning" | "neutral";

export const SUCCESS_HISTORY_KINDS: ReadonlySet<string> = new Set(["review_accepted"]);
export const WARNING_HISTORY_KINDS: ReadonlySet<string> = new Set([
  "review_rejected",
  "escalation",
  "escalation_denied",
  "dispatch_failed",
  "stopped",
  "todo_deleted",
  "todo_remote_gone",
]);
/** 同事派任务的状态名：通过算成功，拒绝 / 取消 / 失效 / 打回算提醒。 */
export const SUCCESS_COLLEAGUE_STATUSES: ReadonlySet<string> = new Set(["approved"]);
export const WARNING_COLLEAGUE_STATUSES: ReadonlySet<string> = new Set([
  "declined",
  "cancelled",
  "gone",
  "returned",
]);
/** 结束类按结局：完成、合并算成功，其余灰。 */
export const SUCCESS_OUTCOMES: ReadonlySet<Outcome> = new Set(["completed", "merged"]);
export const ENDED_KIND = "ended";

/** 自己（或宿主）做的实心圆，别人做的空心圆；过程记录是小灰点。 */
const SOLID: Readonly<Record<TimelineTone, string>> = {
  success: "bg-success",
  info: "bg-info",
  warning: "bg-warning",
  neutral: "bg-fg-subtle",
};
const HOLLOW: Readonly<Record<TimelineTone, string>> = {
  success: "border-2 border-success",
  info: "border-2 border-info",
  warning: "border-2 border-warning",
  neutral: "border-2 border-fg-subtle",
};
export const TIMELINE_DOT_TONE_CLASS = { solid: SOLID, hollow: HOLLOW } as const;
export const TIMELINE_DOT_CLASS = "ml-0.5 mt-1 h-2.5 w-2.5 rounded-full";
export const TIMELINE_PROCESS_DOT_CLASS = "ml-1 mt-1.5 h-1.5 w-1.5 rounded-full bg-line-strong";

export const TIMELINE_ITEM_CLASS =
  "group relative grid grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-2 rounded-md px-1 pb-3 leading-5 last:pb-0";
export const TIMELINE_ITEM_TEXT_CLASS = "text-caption";
export const TIMELINE_PROCESS_TEXT_CLASS = "text-micro";
export const TIMELINE_LINE_CLASS = "min-w-0 break-words text-fg-secondary";
export const TIMELINE_PROCESS_LINE_CLASS = "min-w-0 break-words text-fg-muted";
export const TIMELINE_ANCHOR_CLASS = "bg-info-soft";
export const TIMELINE_RAIL_CLASS =
  "absolute -bottom-0.5 left-3 top-5 w-px -translate-x-1/2 bg-line group-last:hidden";
export const TIMELINE_NOTE_CLASS =
  "col-span-2 col-start-2 mt-1 whitespace-pre-wrap break-words rounded-md bg-surface-hover px-2 py-1 text-fg-secondary";
export const TIMELINE_NOTE_FOLDED_CLASS = "line-clamp-2";
export const TIMELINE_LINK_CLASS = "text-caption text-info hover:underline";
export const TIMELINE_HEAD_CLASS = "mb-1 flex min-h-7 items-center gap-2";
export const TIMELINE_TITLE_GROW_CLASS = "flex-1";
export const TIMELINE_EMPTY_CLASS = "text-caption text-fg-subtle";
export const TIMELINE_MORE_CLASS =
  "mt-2 flex items-center gap-1 text-caption text-info hover:underline";
export const TIMELINE_MORE_ICON_SIZE = 14;

const P = "issues.detail.timeline";
export const TIMELINE_KEY = {
  title: `${P}.title`,
  count: `${P}.count`,
  mode: (mode: TimelineMode) => `${P}.mode.${mode}`,
  modeLabel: `${P}.modeLabel`,
  more: `${P}.more`,
  expand: `${P}.expand`,
  collapse: `${P}.collapse`,
  empty: `${P}.empty`,
} as const;

export const TIMELINE_TEST_ID = {
  section: "issue-detail-timeline",
  more: "issue-timeline-more",
  anchor: "issue-timeline-anchor",
} as const;
