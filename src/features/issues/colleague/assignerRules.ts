/**
 * 派出方按钮的可见性判断（Q272③b、Q274），组件与列表共用；只看宿主下发的 `issue.colleague` 或 UB 状态。
 */
import type { IssueRecord } from "../../../generated/commands";
import {
  ASSIGNER_ACTION,
  ASSIGNER_ACTIONS_BY_STATUS,
  NUDGE_ALLOWED_STATUSES,
  RECALLABLE_STATUSES,
  type AssignerAction,
} from "./assignerConstants";
import { COLLEAGUE_ROLE } from "./constants";
import { colleagueInfoOf } from "./kindGuards";

/** 这个状态下派出方能点哪些按钮；催一下另受 {@link NUDGE_ALLOWED_STATUSES} 约束。 */
export function assignerActionsFor(status: string): readonly AssignerAction[] {
  const actions = ASSIGNER_ACTIONS_BY_STATUS[status] ?? [];
  return actions.filter(
    (action) => action !== ASSIGNER_ACTION.nudge || NUDGE_ALLOWED_STATUSES.includes(status),
  );
}

/** 这条任务是我派给同事的（本机角色 assigner）。 */
export function isAssignedByMe(issue: IssueRecord): boolean {
  return colleagueInfoOf(issue)?.role === COLLEAGUE_ROLE.assigner;
}

/** 这条任务能不能收回：本人是派出方，派任务还在途。 */
export function canRecall(issue: IssueRecord): boolean {
  const info = colleagueInfoOf(issue);
  return !!info && isAssignedByMe(issue) && RECALLABLE_STATUSES.includes(info.status);
}
