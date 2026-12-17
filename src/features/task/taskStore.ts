/**
 * 任务中心 zustand store（设计 §6.3）：任务列表 / 运行记录 / 立即运行 /
 * 调度触发（`TASK_DUE`）的状态与编排。
 *
 * 任务的创建与编辑一律走节点图画布（`taskGraphStore.ts`，结构对齐
 * 视频创作）；运行编排走 `runTask.ts`（纯函数模块）。本文件只做 IPC
 * 调用与状态装配，展示组件全部经 props 消费（F3）。
 */
import { create } from "zustand";
import { tTasks } from "../../i18n/t";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { DESKTOP_NOTIFY_KIND, sendDesktopNotification } from "../../platform/notification";
import { NOTIFY_TOPIC } from "../os-notify/osNotifyConstants";
import { useTaskBuilderStore } from "./builder/taskBuilderStore";
import { runStatusMeta } from "./runStatusMeta";
import { getTaskStartFields, runTaskNow } from "./runTask";
import type { StartFieldDef } from "../../types/workflow";
import type { FlowCancelReason } from "../flow/engine/types";
import type { TaskListItem, TaskRunIndexEntry, TaskRunRecord, TaskTrigger } from "./types";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
  requireAccountScopeToken,
} from "../../platform/accountScope";

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** 每次运行的取消开关；`reason` 只写日志，分清用户取消和应用收尾。 */
interface RunCancellation {
  cancelled: boolean;
  reason: FlowCancelReason;
}
const cancellationByTask = new Map<string, RunCancellation>();

function cancelWith(cancellation: RunCancellation, reason: FlowCancelReason): void {
  if (cancellation.cancelled) return;
  cancellation.reason = reason;
  cancellation.cancelled = true;
}

export function resetTaskRuntimeState(): void {
  for (const cancellation of cancellationByTask.values()) cancelWith(cancellation, "app_exit");
  cancellationByTask.clear();
}

interface TaskStoreState {
  tasks: TaskListItem[];
  tasksLoaded: boolean;
  /** 各任务最近一次 run 摘要（列表徽标）。 */
  lastRunByTask: Record<string, TaskRunIndexEntry>;
  /** 展开运行记录的任务 id（`null` = 收起）。 */
  selectedTaskId: string | null;
  runs: TaskRunIndexEntry[];
  runDetail: TaskRunRecord | null;
  runningTaskIds: string[];
  /** 仅手动触发的运行子集；定时调度可能长期高频执行，阻断式 UI 只等待这里。 */
  manualRunningTaskIds: string[];
  lastError: string | null;

  loadTasks: () => Promise<void>;
  deleteTask: (taskId: string) => Promise<void>;
  toggleEnabled: (taskId: string) => Promise<void>;
  selectTask: (taskId: string) => Promise<void>;
  refreshRuns: (taskId: string) => Promise<void>;
  openRunDetail: (taskId: string, runId: string) => Promise<void>;
  closeRunDetail: () => void;
  prepareManualRun: (taskId: string) => Promise<StartFieldDef[] | null>;
  runNow: (taskId: string, startInputs?: Record<string, unknown>) => Promise<void>;
  cancelRun: (taskId: string) => void;
  /**
   * `TASK_DUE` 事件入口：复用宿主预建 runId 执行并落终态记录。
   * `trigger` 为 `manual` 时是终端 `task.run` 转交给窗口的运行，带终端给的起始输入。
   */
  handleTaskDue: (
    taskId: string,
    runId: string,
    trigger?: TaskTrigger,
    startInputs?: Record<string, unknown>,
  ) => Promise<void>;
  clearError: () => void;
}

export const useTaskStore = create<TaskStoreState>()((set, get) => {
  /** 拉各任务最近一次 run 摘要（列表徽标数据源，best-effort）。 */
  const loadLastRuns = async (tasks: TaskListItem[], generation: number) => {
    const entries = await Promise.all(
      tasks.map(async (t) => {
        try {
          const runs = await invokeCmd(CMD.TASK_RUN_LIST, { taskId: t.id });
          return [t.id, runs[0]] as const;
        } catch {
          return [t.id, undefined] as const;
        }
      }),
    );
    if (!isCurrentAccountScopeGeneration(generation)) return;
    const map: Record<string, TaskRunIndexEntry> = {};
    for (const [id, run] of entries) {
      if (run) map[id] = run;
    }
    set({ lastRunByTask: map });
  };

  /** 执行一次任务并落盘（手动 / 调度共用内核）。 */
  const executeAndPersist = async (
    taskId: string,
    opts?: {
      runId?: string;
      trigger?: TaskTrigger;
      startInputs?: Record<string, unknown>;
    },
  ) => {
    const generation = currentAccountScopeGeneration();
    const scopeToken = requireAccountScopeToken();
    if (get().runningTaskIds.includes(taskId)) return;
    const isManual = opts?.trigger !== "schedule";
    set((state) => ({
      runningTaskIds: [...state.runningTaskIds, taskId],
      manualRunningTaskIds: isManual
        ? [...state.manualRunningTaskIds, taskId]
        : state.manualRunningTaskIds,
    }));
    const cancellation: RunCancellation = { cancelled: false, reason: "task_cancel" };
    cancellationByTask.set(taskId, cancellation);
    try {
      const def = await invokeCmd(CMD.TASK_GET, { taskId });
      if (!isCurrentAccountScopeGeneration(generation)) return;
      if (def.graph.nodes.some((node) => node.type === "human_review")) {
        throw new Error(tTasks("error.reviewRequiresEditor"));
      }
      const record = await runTaskNow(def, {
        ...opts,
        cancelled: () => cancellation.cancelled,
        cancelReason: () => cancellation.reason,
      });
      if (!isCurrentAccountScopeGeneration(generation)) return;
      await invokeCmd(CMD.TASK_RUN_SAVE, { record, scopeToken });
      if (!isCurrentAccountScopeGeneration(generation)) return;
      // 调度触发（用户大概率不在页面）时补一条系统通知（设计 §11）。
      if (record.trigger === "schedule") {
        void sendDesktopNotification(
          tTasks("notify.runFinishedTitle"),
          tTasks("notify.runFinishedBody", {
            name: def.name,
            status: tTasks(runStatusMeta(record.status).labelKey),
          }),
          undefined,
          {
            kind: DESKTOP_NOTIFY_KIND.INFO,
            dedupeKey: `task-run:${record.runId}`,
            topic: NOTIFY_TOPIC.TASK,
          },
        );
      }
      if (get().selectedTaskId === taskId) await get().refreshRuns(taskId);
    } catch (e) {
      if (isCurrentAccountScopeGeneration(generation)) set({ lastError: errMsg(e) });
    } finally {
      cancellationByTask.delete(taskId);
      if (isCurrentAccountScopeGeneration(generation)) {
        set((state) => ({
          runningTaskIds: state.runningTaskIds.filter((id) => id !== taskId),
          manualRunningTaskIds: state.manualRunningTaskIds.filter((id) => id !== taskId),
        }));
      }
    }
  };

  return {
    tasks: [],
    tasksLoaded: false,
    lastRunByTask: {},
    selectedTaskId: null,
    runs: [],
    runDetail: null,
    runningTaskIds: [],
    manualRunningTaskIds: [],
    lastError: null,

    loadTasks: async () => {
      const generation = currentAccountScopeGeneration();
      try {
        const tasks = await invokeCmd(CMD.TASK_LIST);
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set({ tasks, tasksLoaded: true });
        void loadLastRuns(tasks, generation);
      } catch (e) {
        if (isCurrentAccountScopeGeneration(generation)) {
          set({ tasksLoaded: true, lastError: errMsg(e) });
        }
      }
    },

    deleteTask: async (taskId) => {
      const generation = currentAccountScopeGeneration();
      const scopeToken = requireAccountScopeToken();
      try {
        await invokeCmd(CMD.TASK_DELETE, { taskId, scopeToken });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        try {
          await useTaskBuilderStore.getState().deleteTaskConversations(taskId);
        } catch (error) {
          logger.warn("task builder hidden thread cleanup failed:", error);
        }
        if (get().selectedTaskId === taskId) {
          set({ selectedTaskId: null, runs: [], runDetail: null });
        }
        await get().loadTasks();
      } catch (e) {
        if (isCurrentAccountScopeGeneration(generation)) set({ lastError: errMsg(e) });
      }
    },

    toggleEnabled: async (taskId) => {
      const generation = currentAccountScopeGeneration();
      const scopeToken = requireAccountScopeToken();
      try {
        const def = await invokeCmd(CMD.TASK_GET, { taskId });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        await invokeCmd(CMD.TASK_SAVE, {
          definition: { ...def, enabled: !def.enabled, updatedAt: new Date().toISOString() },
          scopeToken,
        });
        await get().loadTasks();
      } catch (e) {
        if (isCurrentAccountScopeGeneration(generation)) set({ lastError: errMsg(e) });
      }
    },

    selectTask: async (taskId) => {
      if (get().selectedTaskId === taskId) {
        set({ selectedTaskId: null, runs: [], runDetail: null });
        return;
      }
      set({ selectedTaskId: taskId, runs: [], runDetail: null });
      await get().refreshRuns(taskId);
    },

    refreshRuns: async (taskId) => {
      const generation = currentAccountScopeGeneration();
      try {
        const runs = await invokeCmd(CMD.TASK_RUN_LIST, { taskId });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        // 异步竞态：期间用户切换了任务则丢弃本次结果。
        if (get().selectedTaskId === taskId) set({ runs });
        if (runs[0]) {
          set({ lastRunByTask: { ...get().lastRunByTask, [taskId]: runs[0] } });
        }
      } catch (e) {
        if (isCurrentAccountScopeGeneration(generation)) set({ lastError: errMsg(e) });
      }
    },

    openRunDetail: async (taskId, runId) => {
      const generation = currentAccountScopeGeneration();
      try {
        const record = await invokeCmd(CMD.TASK_RUN_GET, { taskId, runId });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set({ runDetail: record });
      } catch (e) {
        if (isCurrentAccountScopeGeneration(generation)) set({ lastError: errMsg(e) });
      }
    },

    closeRunDetail: () => set({ runDetail: null }),

    prepareManualRun: async (taskId) => {
      const generation = currentAccountScopeGeneration();
      try {
        const def = await invokeCmd(CMD.TASK_GET, { taskId });
        if (!isCurrentAccountScopeGeneration(generation)) return null;
        if (def.graph.nodes.some((node) => node.type === "human_review")) {
          set({ lastError: tTasks("error.reviewRequiresEditor") });
          return null;
        }
        return getTaskStartFields(def);
      } catch (e) {
        if (isCurrentAccountScopeGeneration(generation)) set({ lastError: errMsg(e) });
        return null;
      }
    },

    runNow: (taskId, startInputs) => executeAndPersist(taskId, { startInputs }),

    cancelRun: (taskId) => {
      const cancellation = cancellationByTask.get(taskId);
      if (cancellation) cancelWith(cancellation, "task_cancel");
    },

    handleTaskDue: (taskId, runId, trigger = "schedule", startInputs) =>
      executeAndPersist(taskId, { runId, trigger, startInputs }),

    clearError: () => set({ lastError: null }),
  };
});
