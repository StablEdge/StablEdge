/**
 * 同事派给我的任务，本机「开始做 / 撤回开始」的非组件入口（看板拖动、派单框选「我自己」用）。
 * 与右栏按钮（`StartToggle` + `useAssigneeTaskAction`）调同一个命令 `issue_colleague_task_action`，
 * 只改宿主映射的 `started_at`、不连 UB；成功后刷新任务列表。失败原样抛给调用方，不吞错误。
 *
 * 这类任务不能走本人任务的 `issue_self_start`：宿主会拒 `ISSUE_COLLEAGUE_TRANSITION`。
 */
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { useIssuesStore } from "../issuesStore";
import type { ReceivedStartAction } from "./inProgress";
import { colleagueInfoOf } from "./kindGuards";
import { ASSIGNEE_ACTION, type AssigneeAction } from "./taskActionConstants";

const TASK_ACTION: Readonly<Record<ReceivedStartAction, AssigneeAction>> = {
  start: ASSIGNEE_ACTION.start,
  stop: ASSIGNEE_ACTION.unstart,
};

/** 任务列表里找不到这条任务或它没有派任务映射（正常不会发生：调用方先按规则判断过）。 */
export const RECEIVED_TASK_MISSING_MESSAGE = "colleague task mapping not found";

export async function runReceivedStart(
  issueId: string,
  action: ReceivedStartAction,
): Promise<void> {
  const store = useIssuesStore.getState();
  const issue = store.issues.find((item) => item.id === issueId);
  const shareUuid = issue ? colleagueInfoOf(issue)?.shareUuid : undefined;
  if (!shareUuid) throw new Error(RECEIVED_TASK_MISSING_MESSAGE);
  await invokeCmd(CMD.ISSUE_COLLEAGUE_TASK_ACTION, {
    input: { shareUuid, action: TASK_ACTION[action], text: null },
    scopeToken: requireAccountScopeToken(),
  });
  await store.refresh();
}
