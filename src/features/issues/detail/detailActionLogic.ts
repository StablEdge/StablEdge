/**
 * 任务详情右栏底部操作区的纯逻辑（详情稿 v13）：当前状态下列哪些操作、各放哪一侧、哪个是主操作、
 * 点了要不要先展开输入框。能不能做仍以 `issueLogic` 和派任务状态为准，这里只管摆放。
 */
import type { IssueRecord } from "../../../generated/commands";
import {
  ACTION_BUTTON_VARIANT,
  type ActionButtonVariant,
} from "../../../shared/ui/actionButtonConstants";
import { receivedStartAction } from "../colleague/inProgress";
import { assignerActionsFor, canRecall, isAssignedByMe } from "../colleague/assignerRules";
import { colleagueInfoOf, isAssignedToMe } from "../colleague/kindGuards";
import {
  ASSIGNEE_KEY,
  SUBMITTABLE_STATUSES,
  TASK_SUMMARY_MAX_CHARS,
} from "../colleague/taskActionConstants";
import { executionActions, issueActions, selfStartAction } from "../issueLogic";
import { DETAIL_KEY } from "./detailConstants";

export const DETAIL_ACTION = {
  stop: "stop",
  close: "close",
  selfStop: "selfStop",
  selfStart: "selfStart",
  reply: "reply",
  resume: "resume",
  retry: "retry",
  deny: "deny",
  reject: "reject",
  approve: "approve",
  accept: "accept",
  submit: "submit",
} as const;
export type DetailAction = (typeof DETAIL_ACTION)[keyof typeof DETAIL_ACTION];

/** 点了之后在原位展开的输入框。 */
export interface DetailActionForm {
  labelKey: string;
  /** 必填：空着不能确认。 */
  required: boolean;
  maxChars?: number;
  /** 另带「结束方式」下拉（结束任务）。 */
  outcome?: boolean;
  /** 打开时预填交付说明（交回）。 */
  prefill?: boolean;
}

interface DetailActionShape {
  labelKey: string;
  /** 放左侧（停止、结束任务）；其余靠右。 */
  lead: boolean;
  form: DetailActionForm | null;
}

export interface DetailActionSpec extends DetailActionShape {
  action: DetailAction;
  variant: ActionButtonVariant;
}

const SHAPE: Readonly<Record<DetailAction, DetailActionShape>> = {
  stop: {
    labelKey: "issues.action.stop",
    lead: true,
    form: { labelKey: DETAIL_KEY.formStop, required: false },
  },
  close: {
    labelKey: "issues.action.close",
    lead: true,
    form: { labelKey: DETAIL_KEY.formClose, required: false, outcome: true },
  },
  selfStop: { labelKey: "issues.action.selfStop", lead: false, form: null },
  selfStart: { labelKey: "issues.action.selfStart", lead: false, form: null },
  reply: {
    labelKey: "issues.action.reply",
    lead: false,
    form: { labelKey: DETAIL_KEY.formReply, required: true },
  },
  resume: {
    labelKey: "issues.action.resume",
    lead: false,
    form: { labelKey: DETAIL_KEY.formResume, required: false },
  },
  retry: { labelKey: "issues.action.retry", lead: false, form: null },
  deny: { labelKey: "issues.action.deny", lead: false, form: null },
  reject: {
    labelKey: "issues.action.reject",
    lead: false,
    form: { labelKey: DETAIL_KEY.returnReason, required: true },
  },
  approve: { labelKey: "issues.action.approve", lead: false, form: null },
  accept: { labelKey: "issues.action.accept", lead: false, form: null },
  submit: {
    labelKey: ASSIGNEE_KEY.submit,
    lead: false,
    form: {
      labelKey: ASSIGNEE_KEY.panelSubmitted,
      required: true,
      maxChars: TASK_SUMMARY_MAX_CHARS,
      prefill: true,
    },
  },
};

/** 显示顺序：左侧的在前，主操作排最右。 */
const ORDER: readonly DetailAction[] = [
  DETAIL_ACTION.stop,
  DETAIL_ACTION.close,
  DETAIL_ACTION.selfStop,
  DETAIL_ACTION.selfStart,
  DETAIL_ACTION.reply,
  DETAIL_ACTION.resume,
  DETAIL_ACTION.retry,
  DETAIL_ACTION.deny,
  DETAIL_ACTION.reject,
  DETAIL_ACTION.approve,
  DETAIL_ACTION.accept,
  DETAIL_ACTION.submit,
];
/** 主操作的候选：按先后取第一个在场的，一行里只有一个主按钮。 */
const PRIMARY_ORDER: readonly DetailAction[] = [
  DETAIL_ACTION.submit,
  DETAIL_ACTION.accept,
  DETAIL_ACTION.approve,
  DETAIL_ACTION.retry,
  DETAIL_ACTION.selfStart,
  DETAIL_ACTION.resume,
];

function presentActions(issue: IssueRecord, readOnly: boolean): Set<DetailAction> {
  const actions = executionActions(issueActions(issue), readOnly);
  const self = readOnly ? null : selfStartAction(issue);
  const info = colleagueInfoOf(issue);
  const present = new Set<DetailAction>();
  if (actions.stop) present.add(DETAIL_ACTION.stop);
  if (actions.close) present.add(DETAIL_ACTION.close);
  if (self === "stop") present.add(DETAIL_ACTION.selfStop);
  if (self === "start") present.add(DETAIL_ACTION.selfStart);
  if (actions.reply) present.add(DETAIL_ACTION.reply);
  if (actions.resume) present.add(DETAIL_ACTION.resume);
  if (actions.retryDelivery) present.add(DETAIL_ACTION.retry);
  if (actions.escalation) present.add(DETAIL_ACTION.deny).add(DETAIL_ACTION.approve);
  if (actions.review) present.add(DETAIL_ACTION.reject);
  if (actions.reviewAccept) present.add(DETAIL_ACTION.accept);
  // 同事派给我的：已接受 / 被打回时可以交回（与原右栏面板同一口径，不看执行区是否只读）。
  if (info && isAssignedToMe(issue) && SUBMITTABLE_STATUSES.includes(info.status)) {
    present.add(DETAIL_ACTION.submit);
  }
  return present;
}

function primaryAction(issue: IssueRecord, present: Set<DetailAction>): DetailAction | null {
  // 还没点「开始做」时主按钮是「开始做」（`StartToggle`），交回退成普通按钮。
  const waitingStart = receivedStartAction(issue) === "start";
  const found = PRIMARY_ORDER.find(
    (action) => present.has(action) && !(waitingStart && action === DETAIL_ACTION.submit),
  );
  if (found) return found;
  if (waitingStart) return null;
  // 执行者在等回答时，回复就是主操作。
  const answering = issue.status === "awaiting_answer" && present.has(DETAIL_ACTION.reply);
  return answering ? DETAIL_ACTION.reply : null;
}

function variantOf(action: DetailAction, primary: DetailAction | null): ActionButtonVariant {
  if (action === primary) return ACTION_BUTTON_VARIANT.PRIMARY;
  if (action === DETAIL_ACTION.stop) return ACTION_BUTTON_VARIANT.DANGER;
  return SHAPE[action].lead ? ACTION_BUTTON_VARIANT.GHOST : ACTION_BUTTON_VARIANT.SOFT;
}

/** 我派给同事的任务另起一行放派出方的按钮（通过 / 打回 / 取消 / 催一下 / 收回）；都没有时不占行。 */
export function showsAssignerRow(issue: IssueRecord): boolean {
  const info = colleagueInfoOf(issue);
  if (!info || !isAssignedByMe(issue)) return false;
  return assignerActionsFor(info.status).length > 0 || canRecall(issue);
}

/** 这条任务现在能做的操作，按显示顺序。`readOnly` 是宿主标的执行区只读（`todo.readOnly`）。 */
export function detailActionSpecs(issue: IssueRecord, readOnly: boolean): DetailActionSpec[] {
  const present = presentActions(issue, readOnly);
  const primary = primaryAction(issue, present);
  return ORDER.filter((action) => present.has(action)).map((action) => ({
    action,
    ...SHAPE[action],
    variant: variantOf(action, primary),
  }));
}
