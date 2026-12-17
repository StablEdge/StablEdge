/**
 * 看板派单框选好负责人后的写操作（Q322）：先改派；选的是「我自己」时接着「开始做」，
 * 让卡片真的到「进行中」。顺序不能反：宿主只让本人负责的任务开始。改派失败就不再开始，
 * 任一步失败都原样抛给调用方（看板顶部提示条），不吞错误。
 *
 * 同事派给我、我交给过 Agent 的任务改回「我自己」时：「开始做」走派任务那套（`runReceivedStart`），
 * 宿主不让它走 `issue_self_start`；已经点过开始、或派任务状态不能开始的就只改派。
 */
import type { IssueRecord } from "../../../generated/commands";
import { pickedAssigneeKind, type AssigneeValue } from "../assigneeValue";
import { PICKED_ASSIGNEE_KIND } from "../colleague/constants";
import { receivedStartAction } from "../colleague/inProgress";
import { isAssignedToMe } from "../colleague/kindGuards";
import { runReceivedStart } from "../colleague/receivedStart";
import { rowReassignInput } from "../colleague/reassignInput";
import { useIssuesStore } from "../issuesStore";

export async function reassignThenStart(issue: IssueRecord, next: AssigneeValue): Promise<void> {
  const store = useIssuesStore.getState();
  await store.reassign(issue.id, rowReassignInput(issue, next));
  if (pickedAssigneeKind(next) !== PICKED_ASSIGNEE_KIND.self) return;
  if (!isAssignedToMe(issue)) {
    await store.selfStart(issue.id);
    return;
  }
  if (receivedStartAction(issue) === "start") await runReceivedStart(issue.id, "start");
}
