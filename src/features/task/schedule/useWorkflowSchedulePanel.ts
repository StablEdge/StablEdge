/**
 * 消息中心「定时」页签里工作流条目的数据入口（见 `workflowCenterItems.ts`）。
 *
 * - 数据同步常驻在 `useTaskHostEvents`（`useWorkflowScheduleSync`），这里只读 store，不发列表请求。
 * - 运行详情按需读：失败的那次、每个 day 条最近的一次；store 按 runId 只读一次，挂几处都不重复。
 * - 内容没变时返回同一个数组引用（多处挂载也共用一份），可以直接放进 useMemo 依赖。
 * - `useWorkflowCenterCount`：只要条数（侧栏「自动化节点」角标），口径与条目一致，不读详情。
 */
import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  buildWorkflowCenterItems,
  sameWorkflowItems,
  WORKFLOW_ITEM_KIND,
  type WorkflowCenterItem,
  type WorkflowRunDetails,
} from "./workflowCenterItems";
import { useWorkflowScheduleSeenStore } from "./workflowScheduleSeenStore";
import { useWorkflowScheduleStore } from "./workflowScheduleStore";

const EMPTY: readonly WorkflowCenterItem[] = [];
const NO_DETAILS: WorkflowRunDetails = {};
/** 上一次交出去的条目：内容相同就继续给它，各处拿到的引用一致。 */
let lastItems: readonly WorkflowCenterItem[] = EMPTY;

function stableItems(next: readonly WorkflowCenterItem[]): readonly WorkflowCenterItem[] {
  if (!sameWorkflowItems(lastItems, next)) lastItems = next.length === 0 ? EMPTY : next;
  return lastItems;
}

/** 要读详情的运行：失败的那次、day 条最近的一次。 */
function detailTargets(items: readonly WorkflowCenterItem[]): Array<[string, string]> {
  return items.map((item) => [
    item.taskId,
    item.kind === WORKFLOW_ITEM_KIND.RUN ? item.run.runId : item.runs[0].runId,
  ]);
}

/** 消息中心工作流条目的条数（详情不影响条数，这里不读）。 */
export function useWorkflowCenterCount(): number {
  const { tasks, runsByTask } = useWorkflowScheduleStore(
    useShallow((s) => ({ tasks: s.tasks, runsByTask: s.runsByTask })),
  );
  const { seenAt, ackedRuns } = useWorkflowScheduleSeenStore(
    useShallow((s) => ({ seenAt: s.seenAt, ackedRuns: s.ackedRuns })),
  );
  return useMemo(() => {
    const input = { tasks, runsByTask, seenAt, ackedRuns, runDetails: NO_DETAILS };
    return buildWorkflowCenterItems(input).length;
  }, [tasks, runsByTask, seenAt, ackedRuns]);
}

export function useWorkflowCenterItems(): readonly WorkflowCenterItem[] {
  const { tasks, runsByTask, runDetails } = useWorkflowScheduleStore(
    useShallow((s) => ({ tasks: s.tasks, runsByTask: s.runsByTask, runDetails: s.runDetails })),
  );
  const { seenAt, ackedRuns } = useWorkflowScheduleSeenStore(
    useShallow((s) => ({ seenAt: s.seenAt, ackedRuns: s.ackedRuns })),
  );
  const items = useMemo(() => {
    const input = { tasks, runsByTask, seenAt, ackedRuns, runDetails };
    return stableItems(buildWorkflowCenterItems(input));
  }, [tasks, runsByTask, seenAt, ackedRuns, runDetails]);
  // 按 (taskId, runId) 内容比较，免得每次渲染都重跑。
  const wanted = JSON.stringify(detailTargets(items));
  useEffect(() => {
    const pairs = JSON.parse(wanted) as Array<[string, string]>;
    for (const [taskId, runId] of pairs) {
      void useWorkflowScheduleStore.getState().loadRunDetail(taskId, runId);
    }
  }, [wanted]);
  return items;
}
