/**
 * 派出方对派任务的动作（Q272③b）：通过 / 打回 / 取消 / 催一下，以及收回（Q274）。
 * 哪个状态出哪些按钮按 {@link ASSIGNER_ACTIONS_BY_STATUS} 查表；与宿主 `transitions::TABLE`、
 * `may_nudge` 一致，最终以 UB 为准。
 */
import type { ColleagueTaskAction } from "./constants";
import { COLLEAGUE_TASK_STATUS, TASK_REASON_MAX_CHARS } from "./taskActionConstants";

export const ASSIGNER_ACTION = {
  approve: "approve",
  return: "return",
  cancel: "cancel",
  nudge: "nudge",
  /** Q274：UB 取消 + 本机改回自己、删映射。 */
  recall: "recall",
} as const satisfies Record<string, ColleagueTaskAction>;
export type AssignerAction = (typeof ASSIGNER_ACTION)[keyof typeof ASSIGNER_ACTION];

/** 催一下只在对方还没接受时（Q277 方案一：维持现状）。 */
export const NUDGE_ALLOWED_STATUSES: readonly string[] = [COLLEAGUE_TASK_STATUS.pending];

/** 每个 UB 状态下派出方能点的按钮（顺序即显示顺序）；不在表里的状态（终态）不出按钮。 */
export const ASSIGNER_ACTIONS_BY_STATUS: Readonly<Record<string, readonly AssignerAction[]>> = {
  [COLLEAGUE_TASK_STATUS.pending]: [ASSIGNER_ACTION.nudge, ASSIGNER_ACTION.cancel],
  [COLLEAGUE_TASK_STATUS.accepted]: [ASSIGNER_ACTION.cancel],
  [COLLEAGUE_TASK_STATUS.returned]: [ASSIGNER_ACTION.cancel],
  [COLLEAGUE_TASK_STATUS.submitted]: [
    ASSIGNER_ACTION.approve,
    ASSIGNER_ACTION.return,
    ASSIGNER_ACTION.cancel,
  ],
};

/** 点了先展开文字框的动作：打回原因必填，取消原因可不填（填了才发）。 */
export const ASSIGNER_TEXT_ACTIONS: readonly AssignerAction[] = [
  ASSIGNER_ACTION.return,
  ASSIGNER_ACTION.cancel,
];
export const ASSIGNER_REQUIRED_TEXT: readonly AssignerAction[] = [ASSIGNER_ACTION.return];
export const ASSIGNER_TEXT_MAX_CHARS = TASK_REASON_MAX_CHARS;

/** 还能收回的状态：非终态（终态时宿主也按幂等成功处理，但不必给入口）。 */
export const RECALLABLE_STATUSES: readonly string[] = Object.keys(ASSIGNER_ACTIONS_BY_STATUS);

const PREFIX = "issues.colleague.assigner";
export const ASSIGNER_KEY = {
  action: {
    [ASSIGNER_ACTION.approve]: `${PREFIX}.action.approve`,
    [ASSIGNER_ACTION.return]: `${PREFIX}.action.return`,
    [ASSIGNER_ACTION.cancel]: `${PREFIX}.action.cancel`,
    [ASSIGNER_ACTION.nudge]: `${PREFIX}.action.nudge`,
    [ASSIGNER_ACTION.recall]: `${PREFIX}.action.recall`,
  } as Readonly<Record<AssignerAction, string>>,
  confirm: {
    [ASSIGNER_ACTION.return]: `${PREFIX}.confirm.return`,
    [ASSIGNER_ACTION.cancel]: `${PREFIX}.confirm.cancel`,
  } as Readonly<Partial<Record<AssignerAction, string>>>,
  placeholder: {
    [ASSIGNER_ACTION.return]: `${PREFIX}.placeholder.return`,
    [ASSIGNER_ACTION.cancel]: `${PREFIX}.placeholder.cancel`,
  } as Readonly<Partial<Record<AssignerAction, string>>>,
  requiredReturn: `${PREFIX}.required.return`,
  nudged: `${PREFIX}.nudged`,
  panelTitle: `${PREFIX}.panel.title`,
  recallTitle: `${PREFIX}.recall.title`,
  recallBody: `${PREFIX}.recall.body`,
} as const;

export const ASSIGNER_TEST_ID = {
  actions: "colleague-assigner-actions",
  nudged: "colleague-assigner-nudged",
  recall: "colleague-task-recall",
} as const;
