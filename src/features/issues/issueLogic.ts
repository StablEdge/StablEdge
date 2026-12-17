/** 任务页的纯逻辑：分组、可执行的操作、错误文案的 key。不碰 store 与 IPC，便于单测。 */
import type { IssueRecord, IssueStatus, Tier } from "../../generated/commands";
import { CommandError } from "../../platform/invoke";
import { ISSUE_ERROR } from "../../platform/issueErrorCodes";
import { isDeclinedBack } from "./colleague/assignerStatus";
import { isHandedBackDelivery, isReceivedInTransit } from "./colleague/inProgress";
import { isAssignedToMe, isSelfAssignee } from "./colleague/kindGuards";
import {
  ISSUE_I18N_PREFIX,
  NEEDS_ME_STATUSES,
  NEVER_OFFERED_TIERS,
  type IssueGroup,
} from "./constants";
import { ESCALATION_DETAIL_TRUNCATED_MARK } from "./escalationConstants";

export function needsMe(status: IssueStatus): boolean {
  return NEEDS_ME_STATUSES.includes(status);
}

/**
 * 一条任务落在哪一组：结束的进「已完成」，需要我处理的进「要我处理」，其余是派出去在跑的。
 * 派给同事被拒绝、回到我手上的宿主算空闲，也进「要我处理」（用户 11-16 定）。
 */
export function issueGroup(issue: IssueRecord): IssueGroup {
  if (issue.status === "ended") return "ended";
  return needsMe(issue.status) || isDeclinedBack(issue) ? "needsMe" : "dispatched";
}

/** 组内排序：要我处理的按优先级高在前，其余按最近更新在前。 */
function compareIssues(a: IssueRecord, b: IssueRecord): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  return b.updatedAt - a.updatedAt;
}

export function groupIssues(issues: readonly IssueRecord[]): Record<IssueGroup, IssueRecord[]> {
  const groups: Record<IssueGroup, IssueRecord[]> = { needsMe: [], dispatched: [], ended: [] };
  for (const issue of issues) groups[issueGroup(issue)].push(issue);
  groups.needsMe.sort(compareIssues);
  groups.dispatched.sort(compareIssues);
  groups.ended.sort((a, b) => (b.endedAt ?? b.updatedAt) - (a.endedAt ?? a.updatedAt));
  return groups;
}

/** 档位下拉的选项：宿主给的可派发档位，再兜底剔掉永不提供的档位。 */
export function offeredTiers(dispatchTiers: readonly Tier[]): Tier[] {
  return dispatchTiers.filter((tier) => !NEVER_OFFERED_TIERS.includes(tier));
}

/** 详情页按钮：哪些操作在当前状态下可用（宿主仍会再校验一遍）。 */
export interface IssueActions {
  reply: boolean;
  /** 能给验收结论（至少能打回）。 */
  review: boolean;
  /** 能点「验收通过」；`review` 为 false 时一定是 false。 */
  reviewAccept: boolean;
  escalation: boolean;
  retryDelivery: boolean;
  stop: boolean;
  close: boolean;
  resume: boolean;
  openThread: boolean;
}

export function issueActions(issue: IssueRecord): IssueActions {
  const open = issue.status !== "ended";
  const agent = issue.assigneeKind === "agent";
  const inTransit = isReceivedInTransit(issue);
  // 同事派来、我已交回的（Q-161）：交回即认可，Agent 的交付不再要我验收。
  const review =
    issue.status === "awaiting_review" && !issue.escalationTier && !isHandedBackDelivery(issue);
  return {
    reply: open && agent && !issue.stopped,
    review,
    // 同事派来、还在途的不给「验收通过」（Q-161）：它只结束本机任务、对方不知道，检查后走「交回」。
    reviewAccept: review && !inTransit,
    escalation: open && Boolean(issue.escalationTier),
    retryDelivery: issue.status === "delivery_failed",
    stop: open && agent && !issue.stopped,
    // 同事派来、还在途的不给「结束任务」（Q-137）：它只关本机、对方不知道，做完走右栏的「交回」。
    close: open && !inTransit,
    // 本人任务也能恢复：宿主 `lifecycle::resume` 不分负责人，前端不另设门槛。
    resume: !open && !issue.stopped,
    openThread: Boolean(issue.assigneeThreadId),
  };
}

/**
 * 宿主标了执行区只读（`todo.readOnly`）时去掉执行区动作：回复、验收、越档审批、重试投递、停止、
 * 结束、恢复都会被宿主 `ensure_writable` 拒绝，不显示按钮；「打开会话」只读，保留。
 */
export function executionActions(actions: IssueActions, readOnly: boolean): IssueActions {
  if (!readOnly) return actions;
  return {
    reply: false,
    review: false,
    reviewAccept: false,
    escalation: false,
    retryDelivery: false,
    stop: false,
    close: false,
    resume: false,
    openThread: actions.openThread,
  };
}

/** 详情页本人「开始做 / 停下」按钮（Q322）：`start` / `stop`，不显示为 `null`。 */
export type SelfStartAction = "start" | "stop";

/**
 * 本人负责、未结束、没有执行会话的任务才给；没记开始时间给「开始做」，记了给「停下」。
 * 同事派给我的任务走派任务那套「开始做」（宿主会拒 `ISSUE_COLLEAGUE_TRANSITION`），这里不给。
 */
export function selfStartAction(issue: IssueRecord): SelfStartAction | null {
  if (issue.status === "ended" || issue.phase === "ended") return null;
  if (!isSelfAssignee(issue) || issue.assigneeThreadId || isAssignedToMe(issue)) return null;
  return issue.selfStartedAt == null ? "start" : "stop";
}

/** 越档待批的动作原文被宿主截断过（只认宿主打的截断标记，不看长度）。 */
export function escalationTruncated(issue: IssueRecord): boolean {
  return Boolean(issue.escalationDetail?.endsWith(ESCALATION_DETAIL_TRUNCATED_MARK));
}

/** 错误的 i18n key；已知的任务错误码有专门文案，其余回落到通用文案并附原始消息。 */
export function issueErrorKey(error: unknown): string {
  const known = Object.values(ISSUE_ERROR) as string[];
  if (CommandError.is(error) && known.includes(error.code)) {
    return `${ISSUE_I18N_PREFIX}.error.${error.code}`;
  }
  return `${ISSUE_I18N_PREFIX}.error.generic`;
}

export function issueErrorDetail(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}
