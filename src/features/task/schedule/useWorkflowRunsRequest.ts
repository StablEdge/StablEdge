/**
 * 任务中心侧接住「打开运行记录」请求（见 `workflowRunsRequest.ts`）。
 *
 * 画布开着时不取（关了会丢未保存的编辑）；取走后切到「任务」子页，打开这个任务的运行记录
 * 模态窗，有 `runId` 就展开那一次。运行记录已经开着的是同一个任务时不再切换（`selectTask` 会收起）。
 */
import { useEffect } from "react";
import { TASK_CENTER_TAB, type TaskCenterTab } from "../constants";
import { useTaskStore } from "../taskStore";
import { useWorkflowRunsRequestStore } from "./workflowRunsRequest";

export function useWorkflowRunsRequest(
  setTab: (tab: TaskCenterTab) => void,
  graphEditorOpen: boolean,
): void {
  const seq = useWorkflowRunsRequestStore((s) => s.seq);
  useEffect(() => {
    if (graphEditorOpen) return;
    const target = useWorkflowRunsRequestStore.getState().take();
    if (!target) return;
    setTab(TASK_CENTER_TAB.TASKS);
    void (async () => {
      const store = useTaskStore.getState();
      if (store.selectedTaskId !== target.taskId) await store.selectTask(target.taskId);
      else await store.refreshRuns(target.taskId);
      if (target.runId) await useTaskStore.getState().openRunDetail(target.taskId, target.runId);
    })();
  }, [seq, graphEditorOpen, setTab]);
}
