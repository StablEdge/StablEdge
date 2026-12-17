/**
 * 任务编辑器的运行轨迹视图态（会话内，不持久化）。
 *
 * 任务域仅依赖 Flow 引擎与展示组件，不反向依赖其他场景域状态。
 */
import { create } from "zustand";
import type { ExecutionLogEntry } from "../../../types/workflow";
import type { TaskRunStep, TaskRunTrace } from "./runTrace";

export type TaskRunPanelTab = "steps" | "logs" | "variables";

interface TaskRunTraceState {
  runId: string | null;
  running: boolean;
  steps: TaskRunStep[];
  logs: ExecutionLogEntry[];
  tab: TaskRunPanelTab;
  /** 测试运行侧栏是否盖住卡片配置。 */
  sidebarOpen: boolean;
  /** 开跑：清空上一轮轨迹、打开侧栏并切到步骤页。 */
  begin: (runId: string) => void;
  apply: (trace: TaskRunTrace) => void;
  finish: () => void;
  setTab: (tab: TaskRunPanelTab) => void;
  openSidebar: () => void;
  closeSidebar: () => void;
  reset: () => void;
}

const IDLE = {
  runId: null,
  running: false,
  steps: [] as TaskRunStep[],
  logs: [] as ExecutionLogEntry[],
  tab: "steps" as TaskRunPanelTab,
  sidebarOpen: false,
};

export const useTaskRunTraceStore = create<TaskRunTraceState>((set) => ({
  ...IDLE,
  begin: (runId) =>
    set({ runId, running: true, steps: [], logs: [], tab: "steps", sidebarOpen: true }),
  apply: (trace) => set({ steps: trace.steps, logs: trace.logs }),
  finish: () => set({ running: false }),
  setTab: (tab) => set({ tab }),
  openSidebar: () => set({ sidebarOpen: true }),
  closeSidebar: () => set({ sidebarOpen: false }),
  reset: () => set(IDLE),
}));
