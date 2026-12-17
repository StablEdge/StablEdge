/**
 * P7-2 抽出：Chat store 的会话 / 消息加载相关 actions。
 *
 * 覆盖：会话列表加载、创建、切换、删除、改名，以及单会话的消息 / 文件
 * 输出加载。所有动作都按需走宿主侧 IPC（`thread_*` / `agent_output_*`），
 * 失败仅记日志，不阻断 UI。
 */
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import type { Thread } from "../../entities/chat/types";
import { THREAD_TITLE_MAX_LENGTH } from "./threadConstants";
import { pickActiveAfterDelete, sortThreadsForSidebar } from "./threadList";
import { useWorkspaceStore } from "../workspaceStore";
import { forgetDeletedThreadLocals } from "./threadDeleteCleanup";
import { deriveActiveStreamMirror } from "./streamingState";
import { markThreadsSeen } from "./threadAttention";
import { recoverHostActiveStreams } from "./sendActions";
import { requireAccountScopeToken } from "../../platform/accountScope";
import {
  focusIfOpenElsewhere,
  threadOwnerWindow,
} from "../../features/multi-window/threadOwnersStore";
import { resolveBootThread } from "../../features/multi-window/bootThread";
import { useThreadWorktreeStore } from "../../features/thread-worktree/threadWorktreeStore";
import { resetThreadHydration, revokeThreadHydration } from "../chatHydrationGate";
import { dropThreadSaveBaseline } from "../chatSaveBaseline";
import { pickBootActiveId } from "./threadSwitchLog";
import type { ChatGet, ChatSet } from "./actionTypes";
import { createSetThreadMode } from "./threadModeAction";
import { createForkThread } from "./threadForkAction";
import { createPromoteSubagent } from "./subagentPromoteAction";
import { createCreateThread } from "./threadCreateAction";
import { focusHoldingGroup, initialChatGroups, withoutThreadInGroups } from "./chatGroupActions";
import { createReleaseThreadHistory } from "./threadReleaseAction";
import { readConversationTabs, restoreConversationTabs } from "../chatTabsPersistence";
import {
  createLoadEarlierMessages,
  createLoadMessages,
  createLoadMessagesAround,
} from "./threadLoadAction";
import { createEnsureThreadHydrated } from "./threadHydrateAction";
import {
  modeFromSignature,
  toThread,
  withOpenTab,
  type ThreadActionsSlice,
} from "./threadActionSupport";

type Set = ChatSet;
type Get = ChatGet;

export { modeSignature } from "./threadActionSupport";

export function createThreadActions(set: Set, get: Get): ThreadActionsSlice {
  return {
    loadConversations: async () => {
      if (get()._loaded) return;
      resetThreadHydration();
      try {
        // 旧数据迁移由宿主 `storage::initialize_with_config_dir` 自动完成，前端不再触发
        // （原 `migrate_legacy_chat_data` 调用已随宿主命令下线移除，P1-1b Step 13）。
        const rows = await invokeCmd(CMD.THREAD_LIST);

        const threads: Thread[] = rows.map(toThread);
        const pendingModeBoundaryByThread = Object.fromEntries(
          threads.flatMap((thread) =>
            thread.cacheBoundaryPending?.reason === "mode_switch"
              ? [[thread.id, thread.cacheBoundaryPending] as const]
              : [],
          ),
        );
        const modeByThread = Object.fromEntries(
          threads.flatMap((thread) => {
            const mode = modeFromSignature(thread.modeSignature);
            return mode ? [[thread.id, mode] as const] : [];
          }),
        );

        const boot = await resolveBootThread(threads);
        const restoredTabs = restoreConversationTabs(
          await readConversationTabs(),
          threads,
          (threadId) => threadOwnerWindow(threadId) !== null,
        );
        const activeId = pickBootActiveId(restoredTabs, boot.threadId); // 同原三元式，顺带记日志
        const fallbackGroups = initialChatGroups();
        set({
          threads,
          modeByThread,
          pendingModeBoundaryByThread,
          activeThreadId: activeId,
          openTabIds: restoredTabs ? restoredTabs.openTabIds : activeId ? [activeId] : [],
          chatGroups: restoredTabs?.chatGroups ?? fallbackGroups.chatGroups,
          focusedChatGroupId: restoredTabs?.focusedChatGroupId ?? fallbackGroups.focusedChatGroupId,
          pinnedTabIds: restoredTabs?.pinnedTabIds ?? [],
          draftWorkspaceUuid: boot.draftWorkspaceUuid,
          _loaded: true,
        });

        if (activeId) {
          const active = threads.find((t) => t.id === activeId);
          if (active) {
            await useWorkspaceStore.getState().syncForThread(active.workspaceUuid);
          }
          await get().loadMessages(activeId);
        } else if (boot.draftWorkspaceUuid) {
          await useWorkspaceStore.getState().syncForThread(boot.draftWorkspaceUuid);
        }
        try {
          await recoverHostActiveStreams(set, get);
        } catch (error) {
          logger.warn("recoverHostActiveStreams failed:", error);
        }
      } catch (e) {
        logger.warn("loadConversations failed:", e);
        set({ _loaded: true });
      }
    },

    refreshThreadList: async (threadId?: string) => {
      try {
        const rows = await invokeCmd(CMD.THREAD_LIST);
        set({ threads: rows.map(toThread) });
      } catch (e) {
        logger.warn("refreshThreadList failed:", e);
        return;
      }
      // 只有正看着这条对话时才重读消息：远端在别的对话里说话不该打断当前这条，
      // 而它自己正在流式时重读会把在途片段替换成库里的旧快照。
      if (!threadId || get().activeThreadId !== threadId) return;
      if (get().streamingByThread[threadId]) return;
      await get().loadMessages(threadId);
    },

    createThread: createCreateThread(set),

    forkThread: createForkThread(set, get),
    promoteSubagent: createPromoteSubagent(set, get),

    switchThread: (id) => {
      // 一个对话只在一个窗口打开：已开在别的窗口就切过去，本窗口不动（宿主说缓存过期再就地开）。
      if (id !== get().activeThreadId && focusIfOpenElsewhere(id, () => get().switchThread(id)))
        return;
      const thread = get().threads.find((t) => t.id === id);
      focusHoldingGroup(get, id); // 跨栏去重：已开在别栏就先聚焦那栏，见 chatGroupActions
      // 多流并行：切换标签不再中断任何在途流，只按新激活 thread 重算流式镜像。
      set((s) => ({
        activeThreadId: id,
        openTabIds: withOpenTab(s.openTabIds, id),
        ...markThreadsSeen(s, id),
        ...deriveActiveStreamMirror(s.streamingByThread, id),
      }));
      if (thread) {
        void useWorkspaceStore.getState().syncForThread(thread.workspaceUuid);
      } else {
        const subagent = get().subagentTabs[id];
        if (subagent) void useWorkspaceStore.getState().syncForThread(subagent.workspaceUuid);
      }
      const renderPage = get().renderPagesByThread?.[id];
      const loadStatus = get().messageLoadStatusByThread[id];
      if (
        loadStatus !== "loading" &&
        (renderPage === undefined ||
          loadStatus === "failed" ||
          (renderPage.segments.length === 0 && (thread?.msgCount ?? 0) > 0))
      ) {
        void get().loadMessages(id);
      }
    },

    setThreadMode: createSetThreadMode(set, get),

    closeTab: (id) => {
      // 多流并行：关闭标签不中断该会话的在途流（流仍在后台进行，重新打开可见）。
      const state = get();
      const prevTabs = state.openTabIds;
      const openTabIds = prevTabs.filter((t) => t !== id);
      let nextActive = state.activeThreadId;
      if (nextActive === id) {
        // 关闭当前会话：优先切到「同工作区」仍打开的相邻标签（优先右侧，其次左侧），
        // 避免关闭标签时连带切换活动工作区；同工作区无剩余标签才回退到任意剩余标签 / 置空。
        const wsOf = (tid: string) =>
          state.threads.find((t) => t.id === tid)?.workspaceUuid ??
          state.subagentTabs[tid]?.workspaceUuid ??
          null;
        const closedWs = wsOf(id);
        const sameWs = prevTabs.filter((t) => wsOf(t) === closedWs);
        const sameIdx = sameWs.indexOf(id);
        const remainSameWs = sameWs.filter((t) => t !== id);
        nextActive =
          remainSameWs[sameIdx] ??
          remainSameWs[sameIdx - 1] ??
          remainSameWs[remainSameWs.length - 1] ??
          openTabIds[0] ??
          null;
      }
      set((s) => ({
        openTabIds,
        activeThreadId: nextActive,
        ...markThreadsSeen(s, nextActive),
        ...deriveActiveStreamMirror(s.streamingByThread, nextActive),
      }));
      if (nextActive && nextActive !== id) {
        const thread = get().threads.find((t) => t.id === nextActive);
        const workspaceUuid =
          thread?.workspaceUuid ?? get().subagentTabs[nextActive]?.workspaceUuid;
        if (workspaceUuid !== undefined)
          void useWorkspaceStore.getState().syncForThread(workspaceUuid);
        const renderPage = get().renderPagesByThread?.[nextActive];
        const loadStatus = get().messageLoadStatusByThread[nextActive];
        if (
          loadStatus !== "loading" &&
          (renderPage === undefined ||
            loadStatus === "failed" ||
            (renderPage.segments.length === 0 && (thread?.msgCount ?? 0) > 0))
        ) {
          void get().loadMessages(nextActive);
        }
      }
    },

    deleteThread: async (id, options) => {
      // 会话被删除：精确取消其在途流（若有），其余在途流不受影响。
      if (get().streamingByThread[id]) {
        get().stopStreaming(id);
      }
      try {
        await invokeCmd(CMD.THREAD_DELETE, {
          id,
          scopeToken: requireAccountScopeToken(),
          cascadeSubagents: options?.cascadeSubagents === true,
        });
      } catch (e) {
        logger.warn("thread_delete failed:", e);
        throw e;
      }
      if (useThreadWorktreeStore.getState().byThread[id]) {
        void useThreadWorktreeStore.getState().refresh();
      }
      revokeThreadHydration(id);
      dropThreadSaveBaseline(id);
      set((s) => {
        const threads = s.threads.filter((t) => t.id !== id);
        const { [id]: _removed, ...rest } = s.segmentsByThread;
        const { [id]: _removedRenderPage, ...renderPagesByThread } = s.renderPagesByThread;
        const { [id]: _removedHydratedRevision, ...hydratedRevisionByThread } =
          s.hydratedRevisionByThread;
        const { [id]: _removedLoadStatus, ...messageLoadStatusByThread } =
          s.messageLoadStatusByThread;
        const { [id]: _removedNotice, ...errorNoticeByThread } = s.errorNoticeByThread;
        const openTabIds = s.openTabIds.filter((t) => t !== id);
        // 删除当前会话：落到同组相邻的标签 / 对话，同组没有就置空，不跨组跳到别的项目或全局
        // （跨组会让侧栏为它展开另一个抽屉，0090）；删的不是当前会话则保持不变。
        const activeThreadId = pickActiveAfterDelete(s, id);
        return {
          threads,
          segmentsByThread: rest,
          renderPagesByThread,
          hydratedRevisionByThread,
          messageLoadStatusByThread,
          errorNoticeByThread,
          openTabIds,
          chatGroups: withoutThreadInGroups(s, id),
          activeThreadId,
          ...markThreadsSeen(s, id, activeThreadId),
          ...deriveActiveStreamMirror(s.streamingByThread, activeThreadId),
        };
      });
      forgetDeletedThreadLocals(id);
      const active = get().threads.find((t) => t.id === get().activeThreadId);
      void useWorkspaceStore.getState().syncForThread(active?.workspaceUuid ?? null);
    },

    renameThread: async (id, title) => {
      const nextTitle = title.trim().slice(0, THREAD_TITLE_MAX_LENGTH);
      if (!nextTitle) return;
      set((s) => ({
        threads: sortThreadsForSidebar(
          s.threads.map((t) =>
            t.id === id ? { ...t, title: nextTitle, updatedAt: Date.now() } : t,
          ),
        ),
      }));
      invokeCmd(CMD.THREAD_UPDATE, {
        request: { id, title: nextTitle },
        scopeToken: requireAccountScopeToken(),
      }).catch((e) => logger.warn("thread_update failed:", e));
    },

    toggleThreadPin: async (id, isPinned) => {
      set((s) => ({
        threads: sortThreadsForSidebar(
          s.threads.map((t) => (t.id === id ? { ...t, isPinned } : t)),
        ),
      }));
      invokeCmd(CMD.THREAD_UPDATE, {
        request: { id, isPinned },
        scopeToken: requireAccountScopeToken(),
      }).catch((e) => logger.warn("thread_update pin failed:", e));
    },

    loadMessages: createLoadMessages(set, get),
    loadEarlierMessages: createLoadEarlierMessages(set, get),
    loadMessagesAround: createLoadMessagesAround(set, get),
    ensureThreadHydrated: createEnsureThreadHydrated(set, get),
    releaseThreadHistory: createReleaseThreadHistory(set, get),
  };
}
