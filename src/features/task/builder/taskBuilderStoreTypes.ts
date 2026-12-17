import type { StoreApi } from "zustand";
import type { ApprovalScope, ChatSegment } from "../../../entities/chat/types";
import type { TaskRunRecord } from "../types";
import type { TaskBuilderConversation } from "./taskBuilderConversations";
import type {
  TaskBuilderApproval,
  TaskBuilderPanelMode,
  TaskBuilderQuestion,
  TaskBuilderShellPolicy,
  TaskGraphOperationHandler,
} from "./taskBuilderTypes";

export interface TaskBuilderStoreState {
  open: boolean;
  panelMode: TaskBuilderPanelMode;
  /** 浮动模式的视口坐标；`null` = 还没摆过，显示时按视口右上取默认位。 */
  floatingPosition: { x: number; y: number } | null;
  floatingSize: { width: number; height: number };
  dockedWidth: number;
  conversationsByTask: Record<string, TaskBuilderConversation[]>;
  /** 当前打开的标签；关掉标签只从这里移除，历史仍在 conversationsByTask。 */
  openTabIdsByTask: Record<string, string[]>;
  activeThreadByTask: Record<string, string>;
  activeTaskId: string | null;
  hydratedTaskId: string | null;
  threadId: string | null;
  streamId: string | null;
  /** 与对话页同构的 segment 列表（含 thinking / tool_call）。 */
  segments: ChatSegment[];
  streaming: boolean;
  streamingThreadId: string | null;
  streamingTurnId: string | null;
  error: string | null;
  pendingQuestion: TaskBuilderQuestion | null;
  pendingApproval: TaskBuilderApproval | null;
  shellPolicy: TaskBuilderShellPolicy;
  modelKey: string;
  enableThinking: boolean;
  effortByModel: Record<string, string>;
  lastRun: TaskRunRecord | null;
  testRunCount: number;
  operationHandler: TaskGraphOperationHandler | null;
  setOpen: (open: boolean) => void;
  setPanelMode: (mode: TaskBuilderPanelMode) => void;
  setFloatingPosition: (position: { x: number; y: number }) => void;
  setFloatingSize: (size: { width: number; height: number }) => void;
  setDockedWidth: (width: number) => void;
  setShellPolicy: (policy: TaskBuilderShellPolicy) => void;
  setModelKey: (modelKey: string) => void;
  setEnableThinking: (enabled: boolean) => void;
  setModelEffort: (modelKey: string, effort: string) => void;
  attachOperationHandler: (handler: TaskGraphOperationHandler | null) => void;
  focusStreamAttention: (taskId: string, threadId: string, segments: ChatSegment[]) => void;
  hydrate: (taskId: string, title: string) => Promise<void>;
  createConversation: (taskId: string, title: string) => Promise<void>;
  switchConversation: (taskId: string, threadId: string) => Promise<void>;
  closeConversation: (taskId: string, threadId: string, title: string) => Promise<void>;
  reorderConversation: (
    taskId: string,
    dragId: string,
    targetId: string,
    placement: "before" | "after",
  ) => void;
  deleteTaskConversations: (taskId: string) => Promise<void>;
  send: (
    taskId: string,
    title: string,
    prompt: string,
    graph: Record<string, unknown>,
  ) => Promise<void>;
  abort: () => Promise<void>;
  submitQuestion: (answer: string) => Promise<void>;
  /** `scope` 是卡上点的那一档（缺省只允许本次）。 */
  submitApproval: (approved: boolean, scope?: ApprovalScope) => Promise<void>;
  reserveTestRun: () => void;
  setLastRun: (record: TaskRunRecord) => void;
  clear: () => void;
}

export type TaskBuilderSet = StoreApi<TaskBuilderStoreState>["setState"];
export type TaskBuilderGet = StoreApi<TaskBuilderStoreState>["getState"];
