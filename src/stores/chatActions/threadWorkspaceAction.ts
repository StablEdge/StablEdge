import type { ChatState } from "../chatState";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { useWorkspaceStore } from "../workspaceStore";
import type { ChatGet, ChatSet } from "./actionTypes";

const inflightRebinds = new Map<string, Promise<unknown>>();
const inflightCreates = new Map<string, Promise<unknown>>();

/** 新对话先在前端乐观出现；首轮发送必须等宿主把 thread → workspace 绑定落库。 */
export function trackThreadCreate(threadId: string, request: Promise<unknown>): void {
  inflightCreates.set(threadId, request);
  const clear = () => {
    if (inflightCreates.get(threadId) === request) inflightCreates.delete(threadId);
  };
  void request.then(clear, clear);
}

export function pendingThreadCreate(threadId: string): Promise<void> | undefined {
  return inflightCreates.get(threadId)?.then(() => undefined);
}

/**
 * 选完项目立刻发送时，首条消息必须等宿主改绑落库，否则 agent 会按旧项目解析文件作用域。
 * 没有在途改绑时返回 undefined，发送保持同步。
 */
export function pendingThreadWorkspaceRebind(threadId: string): Promise<void> | undefined {
  const inflight = inflightRebinds.get(threadId);
  return inflight?.then(
    () => undefined,
    () => undefined,
  );
}

/** 对话已有消息（或正在发第一条）即锁定项目：历史、缓存前缀与文件作用域都以它为准。 */
export function isThreadWorkspaceLocked(state: ChatState, threadId: string | null): boolean {
  if (!threadId) return false;
  if (state.streamingByThread[threadId]) return true;
  const thread = state.threads.find((item) => item.id === threadId);
  if (!thread) return true;
  if ((thread.msgCount ?? 0) > 0) return true;
  return (state.segmentsByThread[threadId] ?? []).some((segment) => segment.role === "user");
}

export function createSetThreadWorkspace(
  set: ChatSet,
  get: ChatGet,
): ChatState["setThreadWorkspace"] {
  return async (threadId, workspaceUuid) => {
    if (!threadId) {
      set({ draftWorkspaceUuid: workspaceUuid });
      await useWorkspaceStore.getState().syncForThread(workspaceUuid);
      return true;
    }
    const state = get();
    if (isThreadWorkspaceLocked(state, threadId)) return false;
    const previous = state.threads.find((thread) => thread.id === threadId)?.workspaceUuid ?? null;
    if (previous === workspaceUuid) return true;

    const apply = (next: string | null) =>
      set((s) => ({
        threads: s.threads.map((thread) =>
          thread.id === threadId ? { ...thread, workspaceUuid: next } : thread,
        ),
      }));
    apply(workspaceUuid);
    if (get().activeThreadId === threadId) {
      void useWorkspaceStore.getState().syncForThread(workspaceUuid);
    }
    const request = invokeCmd(CMD.THREAD_SET_WORKSPACE, {
      id: threadId,
      workspaceUuid,
      scopeToken: requireAccountScopeToken(),
    });
    inflightRebinds.set(threadId, request);
    try {
      await request;
      return true;
    } catch (error) {
      logger.warn("thread_set_workspace failed:", error);
      apply(previous);
      if (get().activeThreadId === threadId) {
        void useWorkspaceStore.getState().syncForThread(previous);
      }
      return false;
    } finally {
      if (inflightRebinds.get(threadId) === request) inflightRebinds.delete(threadId);
    }
  };
}
