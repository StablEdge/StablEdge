/**
 * 消息中心工作流条目上的动作：
 *
 * - 知道了：这一条里的运行记为看过，条目随即消失；同任务的其他条不受影响。多窗口一起消失。
 * - 打开运行记录：同样记为看过，并投递跨页请求，切到任务中心打开这个任务的运行记录、展开这一条
 *   最近的那次（`workflowRunsRequest` → `useCrossPageRequestNavigation` 切页 → `useWorkflowRunsRequest`
 *   取走）。在任务中心打开某任务的运行记录本来就会把整任务记为看过（`subscribeTaskCenter`）。
 */
import { freshRunFinishes, workflowItemRuns, type WorkflowCenterItem } from "./workflowCenterItems";
import { useWorkflowRunsRequestStore } from "./workflowRunsRequest";
import { useWorkflowScheduleSeenStore } from "./workflowScheduleSeenStore";
import { useWorkflowScheduleStore } from "./workflowScheduleStore";

export function ackWorkflowItem(item: WorkflowCenterItem): void {
  const seen = useWorkflowScheduleSeenStore.getState();
  const runs = useWorkflowScheduleStore.getState().runsByTask[item.taskId] ?? [];
  // 算水位要带上已单独看过的那几次（不传单记），否则它们会从单记里掉出去、又变回新。
  const fresh = freshRunFinishes(runs, seen.seenAt[item.taskId], undefined);
  const runIds = workflowItemRuns(item).map((run) => run.runId);
  seen.ackRuns(item.taskId, runIds, fresh);
}

export function openWorkflowItem(item: WorkflowCenterItem): void {
  ackWorkflowItem(item);
  const [latest] = workflowItemRuns(item);
  useWorkflowRunsRequestStore.getState().request({ taskId: item.taskId, runId: latest.runId });
}
