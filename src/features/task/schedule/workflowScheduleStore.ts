/**
 * 定时工作流的数据（消息中心「定时」页签里的工作流条目用）：设了定时的任务 + 各自的运行索引。
 *
 * 与任务中心的 `taskStore` 分开：任务中心页不打开时消息中心也要有数据，而 `taskStore` 只在
 * 任务页挂载时加载。读的是同一套命令（`task_list` / `task_run_list` / `task_run_get`）。
 *
 * - `refresh`：重读任务列表和所有定时任务的运行索引；同步「看过」时间（新任务记为现在、
 *   不再定时的移除），只在看过时间已读进内存后做，免得用空表把记录冲掉。
 * - `refreshTask`：某个任务的运行落盘后（`TASK_RUN_CHANGED`）只重读它，顺带重读列表拿新的下次时间。
 * - `loadRunDetail`：没看过的条目按需读一次运行详情，得出失败卡在哪一步、成功的结果一句；
 *   每次运行只读一次。
 */
import { create } from "zustand";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { PERSIST_KEY } from "../../../platform/storage";
import { scopedPersistStorage } from "../../../platform/scopedStorage";
import type { TaskListItem, TaskRunIndexEntry } from "../types";
import { runDetailOf, type WorkflowRunDetail } from "./workflowFailure";
import { useWorkflowScheduleSeenStore } from "./workflowScheduleSeenStore";

interface WorkflowScheduleState {
  /** 设了定时的任务（含暂停的）。 */
  tasks: TaskListItem[];
  runsByTask: Record<string, TaskRunIndexEntry[]>;
  /** runId → 运行详情里取出的摘要材料；`null` = 读过但读失败了。 */
  runDetails: Record<string, WorkflowRunDetail | null>;
  loaded: boolean;
  refresh: () => Promise<void>;
  refreshTask: (taskId: string) => Promise<void>;
  loadRunDetail: (taskId: string, runId: string) => Promise<void>;
  reset: () => void;
}

const INITIAL = {
  tasks: [] as TaskListItem[],
  runsByTask: {} as Record<string, TaskRunIndexEntry[]>,
  runDetails: {} as Record<string, WorkflowRunDetail | null>,
  loaded: false,
};

const detailFlights = new Set<string>();

async function readScheduledTasks(): Promise<TaskListItem[]> {
  const tasks = await invokeCmd(CMD.TASK_LIST);
  return tasks.filter((task) => task.schedule !== null);
}

async function readRuns(taskId: string): Promise<TaskRunIndexEntry[] | null> {
  try {
    return await invokeCmd(CMD.TASK_RUN_LIST, { taskId });
  } catch (error) {
    logger.warn("workflow schedule: read runs failed", taskId, error);
    return null;
  }
}

/** 看过时间已读进内存才同步，免得作用域还没就绪时把所有任务都记成「刚见到」再被覆盖。 */
function reconcileSeen(tasks: readonly TaskListItem[]): void {
  if (!scopedPersistStorage.isHydrated(PERSIST_KEY.WORKFLOW_SCHEDULE_SEEN_V1)) return;
  useWorkflowScheduleSeenStore.getState().reconcile(
    tasks.map((task) => task.id),
    Date.now(),
  );
}

export const useWorkflowScheduleStore = create<WorkflowScheduleState>()((set, get) => ({
  ...INITIAL,

  refresh: async () => {
    const generation = currentAccountScopeGeneration();
    try {
      const tasks = await readScheduledTasks();
      const runs = await Promise.all(tasks.map((task) => readRuns(task.id)));
      if (!isCurrentAccountScopeGeneration(generation)) return;
      const previous = get().runsByTask;
      const runsByTask: Record<string, TaskRunIndexEntry[]> = {};
      tasks.forEach((task, index) => {
        runsByTask[task.id] = runs[index] ?? previous[task.id] ?? [];
      });
      set({ tasks, runsByTask, loaded: true });
      reconcileSeen(tasks);
    } catch (error) {
      logger.warn("workflow schedule: refresh failed", error);
      if (isCurrentAccountScopeGeneration(generation)) set({ loaded: true });
    }
  },

  refreshTask: async (taskId) => {
    const generation = currentAccountScopeGeneration();
    try {
      const [tasks, runs] = await Promise.all([readScheduledTasks(), readRuns(taskId)]);
      if (!isCurrentAccountScopeGeneration(generation)) return;
      const runsByTask = { ...get().runsByTask };
      if (runs) runsByTask[taskId] = runs;
      // 列表里新出现的定时任务还没读过运行索引：整份重读一次。
      if (tasks.some((task) => runsByTask[task.id] === undefined)) {
        await get().refresh();
        return;
      }
      set({ tasks, runsByTask, loaded: true });
      reconcileSeen(tasks);
    } catch (error) {
      logger.warn("workflow schedule: refresh task failed", taskId, error);
    }
  },

  loadRunDetail: async (taskId, runId) => {
    if (runId in get().runDetails || detailFlights.has(runId)) return;
    detailFlights.add(runId);
    const generation = currentAccountScopeGeneration();
    try {
      const record = await invokeCmd(CMD.TASK_RUN_GET, { taskId, runId });
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set((state) => ({ runDetails: { ...state.runDetails, [runId]: runDetailOf(record) } }));
    } catch (error) {
      logger.warn("workflow schedule: read run detail", runId, error);
      if (isCurrentAccountScopeGeneration(generation)) {
        set((state) => ({ runDetails: { ...state.runDetails, [runId]: null } }));
      }
    } finally {
      detailFlights.delete(runId);
    }
  },

  reset: () => {
    detailFlights.clear();
    set({ ...INITIAL });
  },
}));
