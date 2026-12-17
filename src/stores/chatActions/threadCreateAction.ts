/**
 * `createThread`：新建一条空对话，默认切过去；`activate: false` 时只在当前栏开标签、
 * 不动 `activeThreadId`、也不同步工作区（插件发起的新对话不能把用户正在看的对话抢走，
 * Q459 契约 §3.1 规则 4）。
 *
 * id 用 {@link createThreadId}：宿主 `thread_create` 遇到同 id 会直接返回已有对话，
 * 毫秒时间戳在同一毫秒里建两条就会撞号。
 */
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import { requireAccountScopeToken } from "../../platform/accountScope";
import type { Thread } from "../../entities/chat/types";
import { markThreadHydrated } from "../chatHydrationGate";
import { createThreadId } from "../chatIds";
import { useWorkspaceStore } from "../workspaceStore";
import type { ChatSet } from "./actionTypes";
import { sortThreadsForSidebar } from "./threadList";
import { withOpenTab } from "./threadActionSupport";
import { trackThreadCreate } from "./threadWorkspaceAction";
import type { ThreadSwitchReason } from "./threadSwitchConstants";
import { resolveCreateThreadTitle, type CreateThreadOptions } from "./threadCreateOptions";

// 选项类型已下沉到叶子模块 `./threadCreateOptions`（断 chatState ↔ 本文件的环）；原路径照旧可取。
export type { CreateThreadOptions } from "./threadCreateOptions";

export function createCreateThread(set: ChatSet) {
  return (
    workspaceUuid?: string | null,
    _reason?: ThreadSwitchReason,
    options?: CreateThreadOptions,
  ): string => {
    const id = createThreadId();
    const bound = workspaceUuid ?? null;
    const title = resolveCreateThreadTitle(options);
    const activate = options?.activate !== false;
    const now = Date.now();
    const thread: Thread = {
      id,
      title,
      createdAt: now,
      updatedAt: now,
      cacheEpoch: 1,
      workspaceUuid: bound,
    };
    set((s) => ({
      threads: sortThreadsForSidebar([thread, ...s.threads]),
      ...(activate ? { activeThreadId: id } : {}),
      openTabIds: withOpenTab(s.openTabIds, id),
      segmentsByThread: { ...s.segmentsByThread, [id]: [] },
      renderPagesByThread: {
        ...s.renderPagesByThread,
        [id]: {
          segments: [],
          hasMoreBefore: false,
          minSeqNo: null,
          maxSeqNo: null,
          totalCount: 0,
          revision: 0,
          loadingEarlier: false,
        },
      },
      hydratedRevisionByThread: { ...s.hydratedRevisionByThread, [id]: 0 },
      messageLoadStatusByThread: { ...s.messageLoadStatusByThread, [id]: "loaded" },
    }));
    markThreadHydrated(id);
    const createRequest = invokeCmd(CMD.THREAD_CREATE, {
      id,
      title,
      workspaceUuid: bound,
      scopeToken: requireAccountScopeToken(),
    });
    trackThreadCreate(id, createRequest);
    createRequest.catch((e) => logger.warn("thread_create failed:", e));
    // 不切过去时窗口仍停在用户原来的对话上，工作区也不跟着换。
    if (activate) void useWorkspaceStore.getState().syncForThread(bound);
    return id;
  };
}
