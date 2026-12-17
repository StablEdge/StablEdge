/**
 * 「打开某个任务的运行记录」的跨页请求（消息中心「定时」页签里的工作流条目发起）。
 *
 * 同 `scheduleCenterRequest`：这里只投递，`useCrossPageRequestNavigation` 切到任务中心，
 * 任务中心挂上后取走（`useWorkflowRunsRequest`）：切到「任务」子页、打开这个任务的运行记录，
 * 有 `runId` 时展开那一次。任务画布开着时先不取，等用户关掉画布再取；连发只留最后一个。
 */
import { create } from "zustand";

export interface WorkflowRunsTarget {
  taskId: string;
  /** 要展开的那次运行；没有（还没跑过定时）时只打开列表。 */
  runId: string | null;
}

interface WorkflowRunsRequestState {
  seq: number;
  pending: WorkflowRunsTarget | null;
  request: (target: WorkflowRunsTarget) => void;
  take: () => WorkflowRunsTarget | null;
}

export const useWorkflowRunsRequestStore = create<WorkflowRunsRequestState>((set, get) => ({
  seq: 0,
  pending: null,
  request: (target) => set((s) => ({ seq: s.seq + 1, pending: target })),
  take: () => {
    const target = get().pending;
    if (target) set({ pending: null });
    return target;
  },
}));
