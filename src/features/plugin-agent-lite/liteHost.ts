/**
 * 本模块碰到的全部 store 与宿主能力，集中在这一处：业务文件只经 {@link liteHost} 读写，
 * 单测 mock 这一个模块即可，不必拼整套 chatStore / 宿主命令。
 */
import { isSubagentThreadId } from "../../entities/chat/types";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../platform/accountScope";
import type { ChatState } from "../../stores/chatState";
import { useChatStore } from "../../stores/chatStore";
import { awaitModelCatalog, isCatalogSettled } from "../../stores/chatActions/sendModelGate";
import { hostStreamRunning, hostThreadBusy } from "../../stores/chatActions/streamActiveGuard";
import {
  threadIdleMark,
  waitForThreadIdle,
  type ThreadIdleWake,
} from "../../stores/chatActions/threadIdleSignal";
import {
  isAuthorizedModelKey,
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import { useWorkspaceStore } from "../../stores/workspaceStore";

/** 这一轮用的模型与思考设置。 */
export interface LiteModelChoice {
  modelKey: string;
  enableThinking: boolean;
  reasoningEffort?: string;
}

function workspaceKnown(projectId: string): boolean {
  const workspaces = useWorkspaceStore.getState().state?.workspaces ?? [];
  return workspaces.some((workspace) => workspace.uuid === projectId);
}

export const liteHost = {
  chat: (): ChatState => useChatStore.getState(),
  subscribeChat: (listener: (state: ChatState) => void): (() => void) =>
    useChatStore.subscribe(listener),
  isSubagentThread: (threadId: string): boolean => isSubagentThreadId(threadId),

  /** 项目是否存在；工作区状态还没加载时先加载一次再判。 */
  projectExists: async (projectId: string): Promise<boolean> => {
    if (workspaceKnown(projectId)) return true;
    if (useWorkspaceStore.getState().state) return false;
    await useWorkspaceStore.getState().load();
    return workspaceKnown(projectId);
  },

  /** 模型目录是否已有定论；未定论时 {@link awaitModelCatalog} 等一次。 */
  modelCatalogSettled: (): boolean => isCatalogSettled(useModelStore.getState().catalogStatus),
  awaitModelCatalog: (): Promise<void> => awaitModelCatalog(),
  isModelAuthorized: (modelKey: string): boolean =>
    isAuthorizedModelKey(useModelStore.getState().models, modelKey),
  threadModelKey: (threadId: string | null): string =>
    resolveThreadModelKey(useModelStore.getState(), threadId).trim(),
  /** 对话自己的思考开关与强度（新对话没有记录，回落默认值）。 */
  threadThinking: (threadId: string, modelKey: string): LiteModelChoice => {
    const models = useModelStore.getState();
    const effort = resolveThreadEffort(models, threadId, modelKey);
    return {
      modelKey,
      enableThinking: resolveThreadThinking(models, threadId),
      ...(effort ? { reasoningEffort: effort } : {}),
    };
  },

  hostThreadBusy: (threadId: string): Promise<boolean> => hostThreadBusy(threadId),
  hostStreamRunning: (streamId: string): Promise<boolean> => hostStreamRunning(streamId),
  threadIdleMark: (threadId: string): number => threadIdleMark(threadId),
  waitForThreadIdle: (
    threadId: string,
    fallbackMs: number,
    since: number,
  ): Promise<ThreadIdleWake> => waitForThreadIdle(threadId, fallbackMs, since),

  generation: (): number => currentAccountScopeGeneration(),
  isCurrentGeneration: (generation: number): boolean => isCurrentAccountScopeGeneration(generation),
  newRunId: (): string => globalThis.crypto.randomUUID(),
  now: (): number => Date.now(),
};
