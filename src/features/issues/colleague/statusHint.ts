/**
 * 任务状态下面那一句说明（详情标题下、列表行的提示）用哪个 i18n key。
 *
 * 同事派给我、由我本人负责的任务，宿主派生状态一直是 idle（「没有在执行，等你安排」），和右栏的
 * 「处理中 / 已交回，等验收」对不上。这里和 `issueStatusView` 用同一套判断，说明跟着派任务状态走；
 * 其余任务照旧按宿主状态。交给了 Agent 的一般按宿主状态说（那时在跑的是 Agent）；Agent 交付之后
 * 跟着派任务状态说（Q-161）：还没交回 →「检查后交回」，已交回 →「等对方验收」。
 * 我派给同事的（派出方）也跟着派任务状态说：待接受、已接受、已交回、被拒绝（见 `assignerStatus`）。
 */
import type { IssueRecord } from "../../../generated/commands";
import { sentStatusHintKey } from "./assignerStatus";
import {
  isColleagueInProgress,
  isHandedBackDelivery,
  isLocalOpen,
  isReceivedAwaitingCheck,
} from "./inProgress";
import { colleagueInfoOf, isAssignedToMe, isSelfAssignee } from "./kindGuards";
import { COLLEAGUE_IN_PROGRESS, COLLEAGUE_TASK_STATUS } from "./taskActionConstants";

export const ISSUE_STATUS_HINT_PREFIX = "issues.statusHint.";
export const RECEIVED_STATUS_HINT_PREFIX = "issues.colleague.statusHint.";
/** 状态说明后面接逾期：「{{hint}} · {{overdue}}」。 */
export const ISSUE_STATUS_HINT_OVERDUE_KEY = "issues.detail.statusWithOverdue";

/** 有专门说明的派任务状态；不在这里的（对方已取消、撤回、已通过等）用「对方那边已结束」。 */
const RECEIVED_HINT_STATUSES: readonly string[] = [
  COLLEAGUE_TASK_STATUS.accepted,
  COLLEAGUE_TASK_STATUS.returned,
  COLLEAGUE_TASK_STATUS.submitted,
];
const RECEIVED_HINT_CLOSED = "closed";
/** Agent 已交付、我还没交回（Q-161）。 */
const RECEIVED_HINT_CHECK = "check";

export function issueStatusHintKey(issue: IssueRecord): string {
  const info = colleagueInfoOf(issue);
  const hostKey = `${ISSUE_STATUS_HINT_PREFIX}${issue.status}`;
  const sentKey = sentStatusHintKey(issue);
  if (sentKey) return sentKey;
  if (!info || !isAssignedToMe(issue) || !isLocalOpen(issue)) return hostKey;
  if (!isSelfAssignee(issue)) {
    if (isHandedBackDelivery(issue)) {
      return `${RECEIVED_STATUS_HINT_PREFIX}${COLLEAGUE_TASK_STATUS.submitted}`;
    }
    if (isReceivedAwaitingCheck(issue))
      return `${RECEIVED_STATUS_HINT_PREFIX}${RECEIVED_HINT_CHECK}`;
    return hostKey;
  }
  if (isColleagueInProgress(issue)) return `${RECEIVED_STATUS_HINT_PREFIX}${COLLEAGUE_IN_PROGRESS}`;
  const known = RECEIVED_HINT_STATUSES.includes(info.status);
  return `${RECEIVED_STATUS_HINT_PREFIX}${known ? info.status : RECEIVED_HINT_CLOSED}`;
}
