/**
 * 「处理中」的唯一判断（Q272③a）：接收方在本机点了「开始做」（`startedAt` 有值），且 UB 状态还在
 * {@link STARTABLE_STATUSES}（accepted / returned）里。表格状态列、详情属性、右栏、消息卡都调这里，
 * 不各自判断。UB 状态一变宿主就清 `startedAt`，所以这里不用再比时间。本机任务已关掉（phase 不是
 * open）时既不算处理中，也不出「开始做」，与宿主 `started::may_start` 一致。
 */
import type { IssueRecord, IssueStatus } from "../../../generated/commands";
import { COLLEAGUE_ROLE } from "./constants";
import { colleagueInfoOf } from "./kindGuards";
import { STATUS_LABEL_KEY } from "./statusLabels";
import {
  ASSIGNEE_KEY,
  COLLEAGUE_IN_PROGRESS,
  COLLEAGUE_TASK_STATUS,
  IN_TRANSIT_STATUSES,
  STARTABLE_STATUSES,
  SUBMITTABLE_STATUSES,
} from "./taskActionConstants";

/** 状态列在「处理中」时用的图标。 */
const IN_PROGRESS_GLYPH: IssueStatus = "running";
/** 状态列在「待对方验收」时用的图标：球在对方手上，用排队的等待图标。 */
const AWAITING_PEER_GLYPH: IssueStatus = "queued";
/** 宿主的「待验收」：执行的 Agent 已交付（或有越档动作待批，看 `escalationTier`）。 */
const AWAITING_REVIEW: IssueStatus = "awaiting_review";
export const ISSUE_STATUS_KEY_PREFIX = "issues.status.";
export const OPEN_PHASE: IssueRecord["phase"] = "open";

/** 本机任务还开着。 */
export function isLocalOpen(issue: Pick<IssueRecord, "phase">): boolean {
  return issue.phase === OPEN_PHASE;
}

/** 按 UB 状态、本机开始时间与本机任务是否还开着判断（消息卡只有这几样时用）。 */
export function isStartedInProgress(
  status: string | null | undefined,
  startedAt: number | null | undefined,
  localOpen: boolean,
): boolean {
  return localOpen && startedAt != null && !!status && STARTABLE_STATUSES.includes(status);
}

/** 能不能点「开始做」：UB 状态可开始、本机任务还开着。 */
export function isStartable(status: string, localOpen: boolean): boolean {
  return localOpen && STARTABLE_STATUSES.includes(status);
}

/** 同事派给我的任务，本机「开始做 / 撤回开始」现在能点哪一个（看板拖动与右栏按钮同一口径）。 */
export type ReceivedStartAction = "start" | "stop";

/**
 * 同事派给我、UB 状态可开始、本机任务还开着的才给：没开始给 `start`，已开始给 `stop`（撤回开始）。
 * 其余（不是同事派来的、已交回、已结束）为 null。
 */
export function receivedStartAction(issue: IssueRecord): ReceivedStartAction | null {
  const info = colleagueInfoOf(issue);
  if (!info || info.role !== COLLEAGUE_ROLE.assignee) return null;
  if (!isStartable(info.status, isLocalOpen(issue))) return null;
  return info.startedAt == null ? "start" : "stop";
}

/** 这条任务是同事派给我的，且我已在本机开始做。 */
export function isColleagueInProgress(issue: IssueRecord): boolean {
  const info = colleagueInfoOf(issue);
  return (
    !!info &&
    info.role === COLLEAGUE_ROLE.assignee &&
    isStartedInProgress(info.status, info.startedAt, isLocalOpen(issue))
  );
}

/** 这条任务是同事派给我的，我已交回、在等对方验收（本机任务还开着）。 */
export function isColleagueAwaitingPeer(issue: IssueRecord): boolean {
  const info = colleagueInfoOf(issue);
  return (
    !!info &&
    info.role === COLLEAGUE_ROLE.assignee &&
    isLocalOpen(issue) &&
    info.status === COLLEAGUE_TASK_STATUS.submitted
  );
}

/**
 * 同事派给我的任务还在途：本机任务开着，UB 状态是已接受 / 被打回 / 已交回等验收。在途时不给本机的
 * 「结束任务」「完成」（只关本机、对方不知道），做完走「交回」；对方取消、撤回、已通过之后才能在
 * 本机结束。交给了 Agent 的也算（Agent 做完仍由我交回）。
 */
export function isReceivedInTransit(issue: IssueRecord): boolean {
  const info = colleagueInfoOf(issue);
  return (
    !!info &&
    info.role === COLLEAGUE_ROLE.assignee &&
    isLocalOpen(issue) &&
    IN_TRANSIT_STATUSES.includes(info.status)
  );
}

/** 执行的 Agent 已交付、在等本人看（宿主「待验收」里不是越档待批的那一种）。 */
function hasPendingDelivery(issue: IssueRecord): boolean {
  return issue.status === AWAITING_REVIEW && !issue.escalationTier;
}

/**
 * 同事派给我、交给 Agent 做的任务：Agent 已交付，我还没交回（Q-161）。这时不给本机的「验收通过」
 *（它只结束本机任务、对方不知道），检查后走「交回」，交回即认可；不满意照旧可以打回给 Agent。
 */
export function isReceivedAwaitingCheck(issue: IssueRecord): boolean {
  const info = colleagueInfoOf(issue);
  return (
    !!info &&
    info.role === COLLEAGUE_ROLE.assignee &&
    isLocalOpen(issue) &&
    SUBMITTABLE_STATUSES.includes(info.status) &&
    hasPendingDelivery(issue)
  );
}

/**
 * 我已交回、在等对方验收，而 Agent 的交付在宿主那边还算「待验收」（Q-161）：交回即认可，不再要我
 * 验收。归组、按钮、状态说明都按「等对方」算；宿主的收件箱计数仍含这一条，角标要减掉（`todoCount`）。
 */
export function isHandedBackDelivery(issue: IssueRecord): boolean {
  return isColleagueAwaitingPeer(issue) && hasPendingDelivery(issue);
}

/**
 * 同事派给我的任务已经动起来了：我点过「开始做」，或已交回在等对方验收。宿主算派生状态时不看
 * 派任务映射（一直是 idle），列表与看板归组靠这里把它们放进「进行中」，与状态标签一致。
 */
export function isColleagueUnderway(issue: IssueRecord): boolean {
  return isColleagueInProgress(issue) || isColleagueAwaitingPeer(issue);
}

/** 派任务状态标签显示哪一档：「处理中」或 UB 状态本身。 */
export function colleagueDisplayStatus(
  status: string,
  startedAt: number | null | undefined,
  localOpen: boolean,
): string {
  return isStartedInProgress(status, startedAt, localOpen) ? COLLEAGUE_IN_PROGRESS : status;
}

/**
 * 任务状态列 / 详情属性的图标与文案（v13）：「处理中」时换成运行图标与「处理中」；同事派给我、已交回
 * 时显示「待对方验收」（不再显示宿主的「未开始」）；同事派给我、Agent 已交付还没交回时显示「待检查」；
 * 其余 Agent 已交付的（含派任务已不在途的：对方取消、已通过等）一律显示「待验收」，与归组
 * review 对得上；越档待批等其余状态照旧用宿主文案。
 */
export function issueStatusView(issue: IssueRecord): { glyph: IssueStatus; labelKey: string } {
  if (isColleagueInProgress(issue)) {
    return {
      glyph: IN_PROGRESS_GLYPH,
      labelKey: `${ASSIGNEE_KEY.statusPrefix}${COLLEAGUE_IN_PROGRESS}`,
    };
  }
  if (isColleagueAwaitingPeer(issue)) {
    return { glyph: AWAITING_PEER_GLYPH, labelKey: STATUS_LABEL_KEY.awaitingPeer };
  }
  if (isReceivedAwaitingCheck(issue)) {
    return { glyph: issue.status, labelKey: STATUS_LABEL_KEY.awaitingCheck };
  }
  if (hasPendingDelivery(issue)) {
    return { glyph: issue.status, labelKey: STATUS_LABEL_KEY.toReview };
  }
  return { glyph: issue.status, labelKey: `${ISSUE_STATUS_KEY_PREFIX}${issue.status}` };
}
