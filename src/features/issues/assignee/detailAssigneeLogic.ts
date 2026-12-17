/**
 * 详情右栏「负责」的纯逻辑：这条任务现在能不能改负责人、选的是不是还是现在这位。
 * 不碰 store 与 IPC；写操作在 `DetailAssignee`。
 */
import type { IssueRecord } from "../../../generated/commands";
import type { AssigneeValue } from "../assigneeValue";
import { isLocalOpen } from "../colleague/inProgress";
import { colleagueInfoOf, isAssignedToMe } from "../colleague/kindGuards";
import { isTaskInFlight } from "../colleague/taskStatus";
import { assigneeValueOf } from "../list/rowActions";

export const DETAIL_ASSIGNEE_TEST_ID = "issue-detail-assignee";
/** 同事派给我的任务交给 Agent 前的说明（最多做到哪、谁验收、谁交回）。 */
export const DETAIL_ASSIGNEE_RECEIVED_HINT_KEY = "issues.detail.assignee.receivedHint";

/**
 * 能不能改负责人：与宿主 `reassign::open_issue` 同口径（未结束、没被停止），执行区只读的镜像
 * （`todo.readOnly`，宿主 `ensure_writable` 会拒）也不能改。
 */
export function assigneeEditable(issue: IssueRecord, readOnly: boolean): boolean {
  return !readOnly && isLocalOpen(issue) && !issue.stopped && issue.status !== "ended";
}

/**
 * 选的还是现在这位负责人：不调命令。宿主对「本人再选本人」会清掉开始时间、对「同一条对话再选一次」
 * 会重新投递，在详情里点一下当前项不该有这些副作用。
 * 同一位同事只有派任务还在途时才算同一位：已到终态（如对方那边已失效）再选就是重新派出，放行。
 */
export function isSameAssignee(issue: IssueRecord, next: AssigneeValue): boolean {
  const current = assigneeValueOf(issue);
  if (next.colleague || current.colleague) {
    const info = colleagueInfoOf(issue);
    return (
      !!next.colleague &&
      next.colleague.userUuid === current.colleague?.userUuid &&
      !!info &&
      isTaskInFlight(info.status)
    );
  }
  if (next.assignee !== current.assignee) return false;
  return next.assignee !== "existingThread" || next.assigneeThread === current.assigneeThread;
}

/** 要不要显示「交给 Agent」的说明：同事派给我的、现在还能改负责人的任务。 */
export function showsReceivedHint(issue: IssueRecord, editable: boolean): boolean {
  return editable && isAssignedToMe(issue);
}
