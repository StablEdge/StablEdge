/**
 * 接收方对派任务的动作（Q175-D9）：接受 / 拒绝 / 交回。状态值与宿主
 * `src-tauri/src/issues/colleague/constants.rs` 的 `status` 模块一致，文字上限与宿主
 * `TASK_REASON_MAX_CHARS` / `TASK_SUMMARY_MAX_CHARS` 一致（`constants.test.ts` 对照）。
 *
 * 状态回传只走 UB task status（`issue_colleague_task_action`），不走回写。
 */
import type { StatusTagTone } from "../../../shared/ui/StatusTag";
import type { ColleagueTaskAction } from "./constants";

/** UB `task.status`。UB 状态机没有「进行中」，接受后到交回前一直是 accepted。 */
export const COLLEAGUE_TASK_STATUS = {
  pending: "pending",
  accepted: "accepted",
  declined: "declined",
  submitted: "submitted",
  returned: "returned",
  approved: "approved",
  cancelled: "cancelled",
  /** 只在本机（Q278）：同步时 UB 回 SHARE_NOT_FOUND，对方那边已不存在；宿主 `status::GONE`。 */
  gone: "gone",
  /** 只在本机：同步时 UB 回 410 / 5625，这条转发已被撤回；宿主 `status::REVOKED`。 */
  revoked: "revoked",
} as const;
export type ColleagueTaskStatus =
  (typeof COLLEAGUE_TASK_STATUS)[keyof typeof COLLEAGUE_TASK_STATUS];

/** 拒绝原因、交回说明的上限（字符）。 */
export const TASK_REASON_MAX_CHARS = 500;
export const TASK_SUMMARY_MAX_CHARS = 2_000;

/**
 * 接收方能做的三步，以及必须带文字的两步。`repair` 只走本机：UB 已是 accepted、本机没有这条映射时
 * 补建待办（宿主 `accept::repair`），不发 UB；`lookup` 只读本机映射。
 */
export const ASSIGNEE_ACTION = {
  accept: "accept",
  decline: "decline",
  submit: "submit",
  repair: "repair",
  lookup: "lookup",
  /** 只在本机（Q272③a）：「开始做」「撤回开始」，只改 `started_at`，不发 UB。 */
  start: "start",
  unstart: "unstart",
} as const satisfies Record<string, ColleagueTaskAction>;
export type AssigneeAction = (typeof ASSIGNEE_ACTION)[keyof typeof ASSIGNEE_ACTION];

export const TEXT_MAX_CHARS: Readonly<Partial<Record<AssigneeAction, number>>> = {
  [ASSIGNEE_ACTION.decline]: TASK_REASON_MAX_CHARS,
  [ASSIGNEE_ACTION.submit]: TASK_SUMMARY_MAX_CHARS,
};

/** 宿主回的本机映射：还在查（或查失败）/ 没有 / 有 / 有但本机已删除（Q261 墓碑）。 */
export const LOCAL_MAPPING = {
  unknown: "unknown",
  none: "none",
  mapped: "mapped",
  deleted: "deleted",
} as const;

/** 宿主 `MappedState` 的 `state` 取值（serde snake_case 标签）。 */
export const HOST_MAPPED_STATE = {
  none: "none",
  mapped: "mapped",
  deleted: "deleted",
} as const;

/** 还能交回的状态（宿主 transitions：accepted / returned → submitted）。 */
export const SUBMITTABLE_STATUSES: readonly string[] = [
  COLLEAGUE_TASK_STATUS.accepted,
  COLLEAGUE_TASK_STATUS.returned,
];

/** 能点「开始做」的 UB 状态（宿主 `status::STARTABLE`）；开始后在这些状态里显示「处理中」。 */
export const STARTABLE_STATUSES: readonly string[] = [
  COLLEAGUE_TASK_STATUS.accepted,
  COLLEAGUE_TASK_STATUS.returned,
];

/**
 * 同事派来的任务「还在途」的 UB 状态：还能交回，或已交回在等对方验收。在途时本机不给「结束任务」
 *（它只关本机、不通知对方），做完只走「交回」（Q-137）。
 */
export const IN_TRANSIT_STATUSES: readonly string[] = [
  COLLEAGUE_TASK_STATUS.accepted,
  COLLEAGUE_TASK_STATUS.returned,
  COLLEAGUE_TASK_STATUS.submitted,
];

/** 只在前端的显示状态：接收方已在本机开始做（不是 UB 状态）。 */
export const COLLEAGUE_IN_PROGRESS = "inProgress" as const;
export const IN_PROGRESS_TONE: StatusTagTone = "run";

export const STATUS_TONE: Readonly<Record<ColleagueTaskStatus, StatusTagTone>> = {
  pending: "wait",
  accepted: "run",
  declined: "off",
  submitted: "wait",
  returned: "bad",
  approved: "ok",
  cancelled: "off",
  gone: "off",
  revoked: "off",
};

/** i18n 键（pages 命名空间）。 */
const PREFIX = "issues.colleague";
/** 派任务卡「去恢复」（Q242×Q261）的文案键。 */
export const RESTORE_KEY = {
  restore: "issues.colleagueShare.restore",
  deletedHint: "issues.colleagueShare.deletedHint",
} as const;
export const ASSIGNEE_KEY = {
  accept: `${PREFIX}.action.accept`,
  decline: `${PREFIX}.action.decline`,
  confirmDecline: `${PREFIX}.action.confirmDecline`,
  cancel: `${PREFIX}.action.cancel`,
  submit: `${PREFIX}.action.submit`,
  openTodo: `${PREFIX}.action.openTodo`,
  repair: `${PREFIX}.action.repair`,
  start: `${PREFIX}.action.start`,
  unstart: `${PREFIX}.action.unstart`,
  reasonPlaceholder: `${PREFIX}.reasonPlaceholder`,
  required: {
    [ASSIGNEE_ACTION.decline]: `${PREFIX}.required.decline`,
    [ASSIGNEE_ACTION.submit]: `${PREFIX}.required.submit`,
  } as Readonly<Partial<Record<AssigneeAction, string>>>,
  statusPrefix: `${PREFIX}.status.`,
  panelSubmitted: `${PREFIX}.panel.submitted`,
  /** Q278：对方那边已不存在（本机状态 gone）。 */
  gone: `${PREFIX}.gone`,
} as const;

export const ASSIGNEE_TEST_ID = {
  actions: "colleague-task-actions",
  input: "colleague-task-text",
  status: "colleague-task-status",
  error: "colleague-task-error",
  gone: "colleague-task-gone",
  cancelReason: "colleague-task-cancel-reason",
  start: "colleague-task-start",
  unstart: "colleague-task-unstart",
  deletedHint: "colleague-task-deleted-hint",
} as const;
