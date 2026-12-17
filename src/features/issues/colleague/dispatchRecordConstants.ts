/**
 * 派出记录（待办历史 F3b，界面稿 1 ③、4 ②）的常量。记录由宿主 `issue_dispatch_records` 从历史推导
 *（`src-tauri/src/issues/colleague/dispatch_records.rs`），每一次把任务派给同事算一条。
 */
import type { DispatchOutcome } from "../../../generated/commands";
import type { ToneTagTone } from "../../../shared/ui/ToneTag";

/** 「派出未成」：这一次派出已经终止、但没做成（任务本身可能还开着）。在途和通过的不算。 */
export const UNFINISHED_DISPATCH_OUTCOMES: ReadonlySet<DispatchOutcome> = new Set([
  "declined",
  "recalled",
  "system_cancelled",
  "gone",
  "revoked",
  "superseded",
  "failed",
]);

/** 历史里有这些种类才可能有派出记录（同宿主 `dispatched`、`dispatch_failed`），没有就不去读。 */
export const DISPATCH_HISTORY_KINDS: ReadonlySet<string> = new Set([
  "dispatched",
  "dispatch_failed",
]);

/** 用 Record 让宿主新增结局时编译期提醒补齐。 */
export const DISPATCH_OUTCOME_TONE: Readonly<Record<DispatchOutcome, ToneTagTone>> = {
  in_flight: "info",
  approved: "success",
  declined: "warning",
  recalled: "warning",
  system_cancelled: "warning",
  gone: "neutral",
  revoked: "neutral",
  superseded: "neutral",
  failed: "danger",
};

/** 记录行上「任务现在怎样」：还在我手上 / 已结束 / 改派给了别的同事 / 交给了 Agent 或对话。 */
export type DispatchIssueState = "self" | "ended" | "reassigned" | "other";

const P = "issues.dispatchRecord";
export const DISPATCH_RECORD_KEY = {
  outcome: (outcome: DispatchOutcome) => `${P}.outcome.${outcome}`,
  /** 「派给 {{name}} · {{outcome}}」，有原因时再接「：{{reason}}」。 */
  line: `${P}.line`,
  lineReason: `${P}.lineReason`,
  state: (state: DispatchIssueState) => `${P}.state.${state}`,
  peerUnknown: `${P}.peerUnknown`,
  sideTitle: `${P}.sideTitle`,
  sideOpen: `${P}.sideOpen`,
} as const;

/** 行 id 前缀：和任务 id 分开，列表 key 不撞。 */
export const DISPATCH_ROW_ID_PREFIX = "dispatch:";

/** 列表里记录行的状态列：空心提醒色圆点（任务本身没结束，只是那一次没成）。 */
export const DISPATCH_ROW_DOT_CLASS = "h-2.5 w-2.5 rounded-full border-2 border-warning";

/** 详情右栏的派出记录小卡。 */
export const DISPATCH_SIDE_LIST_CLASS = "flex flex-col gap-1.5";
export const DISPATCH_SIDE_CARD_CLASS =
  "w-full rounded-md border border-line bg-surface px-2.5 py-2 text-left text-caption hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus";
export const DISPATCH_SIDE_CARD_HEAD_CLASS = "flex items-center gap-1.5";
export const DISPATCH_SIDE_NAME_CLASS = "min-w-0 truncate font-medium text-fg";
export const DISPATCH_SIDE_TIME_CLASS = "ml-auto shrink-0 tabular-nums text-fg-subtle";
export const DISPATCH_SIDE_REASON_CLASS = "mt-1 block line-clamp-2 break-words text-fg-muted";
export const DISPATCH_SIDE_TITLE_CLASS = "mb-1.5 flex items-center gap-1.5";

export const DISPATCH_RECORD_TEST_ID = {
  side: "issue-dispatch-records",
  card: "issue-dispatch-record",
  row: "issue-dispatch-row",
} as const;
