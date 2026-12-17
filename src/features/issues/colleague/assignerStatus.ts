/**
 * 派出方（我派给同事）看到的状态（用户 11-16 定）。宿主按 UB 状态改本机进展：待接受时是「空闲」、
 * 已接受是「进行中」、交回后是「待验收」、被拒绝后负责人改回我自己并回到「空闲」。只看宿主状态，
 * 看不出在等对方接受，也看不出被拒绝了，所以状态列、标题下的说明、负责人 chip、归组都按这里显示。
 * 已交回的状态名沿用 v13e 的「待验收」（`STATUS_LABEL_KEY.toReview`），这里只补说明句。
 */
import type { IssueRecord, IssueStatus } from "../../../generated/commands";
import { DECLINED_BACK_KEY } from "../list/declinedBackConstants";
import { COLLEAGUE_ROLE } from "./constants";
import { isLocalOpen, issueStatusView } from "./inProgress";
import {
  colleagueInfoOf,
  isColleagueAssignee,
  isSelfAssignee,
  type IssueColleagueInfoLocal,
} from "./kindGuards";
import { ASSIGNEE_KEY, COLLEAGUE_TASK_STATUS } from "./taskActionConstants";

/** 派出方状态说明的 i18n key 前缀（pages 命名空间），后面接派任务状态。 */
export const SENT_HINT_PREFIX = "issues.colleague.statusHint.sent.";
/** chip 小字：被拒绝后负责人已改回我自己，小字写「{{name}} 已拒绝」。 */
export const SENT_DECLINED_BY_KEY = "issues.colleague.declinedBy";

/** 在同事手上、有专门说明的派任务状态（被拒绝的另算，见 {@link isDeclinedBack}）。 */
const SENT_HINT_STATUSES: readonly string[] = [
  COLLEAGUE_TASK_STATUS.pending,
  COLLEAGUE_TASK_STATUS.accepted,
  COLLEAGUE_TASK_STATUS.submitted,
];
const IDLE: IssueStatus = "idle";
/** 待接受：球在对方手上，用等待图标。 */
const PENDING_GLYPH: IssueStatus = "queued";
const ACCEPTED_GLYPH: IssueStatus = "running";
/** 被拒绝：要我处理，用「卡住了」的提醒图标。 */
const DECLINED_GLYPH: IssueStatus = "stuck";

/** 负责人 chip 名字后面的小字：文案键，带名字时用 `name` 插值。 */
export interface AssigneeChipNote {
  key: string;
  name?: string;
}

export interface TaskStatusView {
  glyph: IssueStatus;
  labelKey: string;
}

/** 我派出去、还在同事手上的派任务：本机任务开着、没停止、负责人仍是同事。 */
function sentInFlight(issue: IssueRecord): IssueColleagueInfoLocal | null {
  const info = colleagueInfoOf(issue);
  if (!info || info.role !== COLLEAGUE_ROLE.assigner) return null;
  if (!isLocalOpen(issue) || issue.stopped || !isColleagueAssignee(issue)) return null;
  return info;
}

/**
 * 同事拒绝了我派的任务、我还没处理：宿主已把负责人改回我自己、进展回到空闲。改派、交给 Agent、
 * 自己点「开始做」或结束任务之后就不算了；我自己收回的（cancelled）也不算。宿主收件箱计数
 * （`issues::service::declined_back`，托盘、系统提醒读它）同一口径，两边共用金样
 * `src-tauri/tests/fixtures/issue_declined_back_cases.json`。
 */
export function isDeclinedBack(issue: IssueRecord): boolean {
  const info = colleagueInfoOf(issue);
  return (
    !!info &&
    info.role === COLLEAGUE_ROLE.assigner &&
    info.status === COLLEAGUE_TASK_STATUS.declined &&
    isLocalOpen(issue) &&
    !issue.stopped &&
    isSelfAssignee(issue) &&
    issue.status === IDLE &&
    issue.selfStartedAt == null
  );
}

/** 被拒绝退回的任务：谁拒绝的、写了什么原因（没带出来的为空串）；不是这种任务返回 null。 */
export function declinedBackDetail(issue: IssueRecord): { name: string; reason: string } | null {
  if (!isDeclinedBack(issue)) return null;
  const info = colleagueInfoOf(issue);
  return { name: info?.assigneeDisplay.trim() ?? "", reason: info?.reason?.trim() ?? "" };
}

function statusLabelKey(status: string): string {
  return `${ASSIGNEE_KEY.statusPrefix}${status}`;
}

/**
 * 派出方的待接受、已接受按派任务状态显示；被拒绝退回的写「待处理」（用户 11-19 定：任务已回到
 * 我手上、等我处理，「已拒绝」只留在负责人 chip 的小字里，见 {@link sentChipNote}）；
 * 其余返回 null。
 */
export function sentStatusView(issue: IssueRecord): TaskStatusView | null {
  if (isDeclinedBack(issue)) {
    return { glyph: DECLINED_GLYPH, labelKey: DECLINED_BACK_KEY.status };
  }
  const status = sentInFlight(issue)?.status;
  if (status === COLLEAGUE_TASK_STATUS.pending) {
    return { glyph: PENDING_GLYPH, labelKey: statusLabelKey(status) };
  }
  if (status === COLLEAGUE_TASK_STATUS.accepted) {
    return { glyph: ACCEPTED_GLYPH, labelKey: statusLabelKey(status) };
  }
  return null;
}

/** 状态列、看板卡、详情标题旁的图标与文案：先看派出方状态，其余同 `issueStatusView`。 */
export function taskStatusView(issue: IssueRecord): TaskStatusView {
  return sentStatusView(issue) ?? issueStatusView(issue);
}

/** 派出方的状态说明 key：待接受 / 已接受 / 已交回 / 被拒绝；不是这几种返回 null。 */
export function sentStatusHintKey(issue: IssueRecord): string | null {
  if (isDeclinedBack(issue)) return `${SENT_HINT_PREFIX}${COLLEAGUE_TASK_STATUS.declined}`;
  const status = sentInFlight(issue)?.status;
  return status && SENT_HINT_STATUSES.includes(status) ? `${SENT_HINT_PREFIX}${status}` : null;
}

/**
 * 负责人 chip 名字后面的小字：还在等同事接受写「待接受」；被拒绝后（chip 已显示我自己）写
 * 「{{name}} 已拒绝」，没有名字时写「已拒绝」。其余不写。
 */
export function sentChipNote(issue: IssueRecord): AssigneeChipNote | null {
  if (isDeclinedBack(issue)) {
    const name = colleagueInfoOf(issue)?.assigneeDisplay.trim() ?? "";
    const declined = statusLabelKey(COLLEAGUE_TASK_STATUS.declined);
    return name ? { key: SENT_DECLINED_BY_KEY, name } : { key: declined };
  }
  const status = sentInFlight(issue)?.status;
  return status === COLLEAGUE_TASK_STATUS.pending ? { key: statusLabelKey(status) } : null;
}
