import { tChat } from "../../../i18n/t";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
  requireAccountScopeToken,
} from "../../../platform/accountScope";
import {
  beginTaskBuilderNavigation,
  conversationIds,
  isCurrentTaskBuilderNavigation,
  openTabsForTask,
  withOpenTab,
  type TaskBuilderConversation,
} from "./taskBuilderConversations";
import {
  ensureTaskBuilderThread,
  loadTaskBuilderSegments,
  taskBuilderThreadId,
} from "./taskBuilderPersistence";
import type {
  TaskBuilderGet,
  TaskBuilderSet,
  TaskBuilderStoreState,
} from "./taskBuilderStoreTypes";

type ConversationActions = Pick<
  TaskBuilderStoreState,
  | "hydrate"
  | "createConversation"
  | "switchConversation"
  | "closeConversation"
  | "reorderConversation"
  | "deleteTaskConversations"
>;

const operationErrorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const deleteHiddenBuilderThread = async (threadId: string): Promise<void> => {
  await invokeCmd(CMD.THREAD_DELETE, {
    id: threadId,
    scopeToken: requireAccountScopeToken(),
  }).catch(() => undefined);
};

const makeSessionId = (): string =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const defaultConversationTitle = (index: number): string =>
  `${tChat("tabs.defaultTitle")} ${index}`;

const hydrationByTask = new Map<string, Promise<void>>();
let latestHydrationTaskId: string | null = null;

export function resetTaskBuilderRuntimeState(): void {
  hydrationByTask.clear();
  latestHydrationTaskId = null;
}

export function clearLatestHydrationTask(): void {
  latestHydrationTaskId = null;
}

export const createConversationActions = (
  set: TaskBuilderSet,
  get: TaskBuilderGet,
): ConversationActions => ({
  hydrate: async (taskId, title) => {
    const generation = currentAccountScopeGeneration();
    const hydrationKey = `${generation}:${taskId}`;
    if (get().hydratedTaskId === taskId) return;
    latestHydrationTaskId = hydrationKey;
    const existing = hydrationByTask.get(hydrationKey);
    if (existing) {
      await existing;
      return;
    }
    const navigationRevision = beginTaskBuilderNavigation();
    const hydration = (async () => {
      try {
        let conversations = get().conversationsByTask[taskId] ?? [];
        if (conversations.length === 0) {
          const now = Date.now();
          const legacyThreadId = taskBuilderThreadId(taskId);
          conversations = [
            {
              id: legacyThreadId,
              title: defaultConversationTitle(1),
              createdAt: now,
              updatedAt: now,
            },
          ];
          set((state) => ({
            conversationsByTask: {
              ...state.conversationsByTask,
              [taskId]: conversations,
            },
            activeThreadByTask: {
              ...state.activeThreadByTask,
              [taskId]: legacyThreadId,
            },
          }));
        }
        const preferredThreadId = get().activeThreadByTask[taskId];
        const threadId = conversations.some((item) => item.id === preferredThreadId)
          ? preferredThreadId
          : conversations[0].id;
        await ensureTaskBuilderThread(threadId, title);
        const segments = await loadTaskBuilderSegments(threadId);
        if (!isCurrentAccountScopeGeneration(generation)) return;
        if (latestHydrationTaskId !== hydrationKey) return;
        if (!isCurrentTaskBuilderNavigation(navigationRevision)) return;
        if (get().streaming && get().activeTaskId !== taskId) return;
        set({
          activeTaskId: taskId,
          hydratedTaskId: taskId,
          threadId,
          segments,
          activeThreadByTask: {
            ...get().activeThreadByTask,
            [taskId]: threadId,
          },
          openTabIdsByTask: {
            ...get().openTabIdsByTask,
            [taskId]: withOpenTab(
              openTabsForTask(get().openTabIdsByTask, conversations, taskId),
              threadId,
            ),
          },
          error: null,
          pendingQuestion: null,
          pendingApproval: null,
          lastRun: null,
          testRunCount: 0,
        });
      } catch (error) {
        if (
          isCurrentAccountScopeGeneration(generation) &&
          latestHydrationTaskId === hydrationKey &&
          isCurrentTaskBuilderNavigation(navigationRevision)
        ) {
          set({ error: operationErrorText(error) });
        }
      }
    })();
    hydrationByTask.set(hydrationKey, hydration);
    try {
      await hydration;
    } finally {
      hydrationByTask.delete(hydrationKey);
    }
  },

  createConversation: async (taskId, title) => {
    const navigationRevision = beginTaskBuilderNavigation();
    const conversations = get().conversationsByTask[taskId] ?? [];
    const now = Date.now();
    const threadId = taskBuilderThreadId(taskId, makeSessionId());
    await ensureTaskBuilderThread(threadId, title);
    if (!isCurrentTaskBuilderNavigation(navigationRevision)) {
      await deleteHiddenBuilderThread(threadId);
      return;
    }
    const conversation: TaskBuilderConversation = {
      id: threadId,
      title: defaultConversationTitle(conversations.length + 1),
      createdAt: now,
      updatedAt: now,
    };
    set((state) => ({
      activeTaskId: taskId,
      hydratedTaskId: taskId,
      threadId,
      segments: [],
      error: null,
      conversationsByTask: {
        ...state.conversationsByTask,
        [taskId]: [...conversations, conversation],
      },
      openTabIdsByTask: {
        ...state.openTabIdsByTask,
        [taskId]: withOpenTab(
          state.openTabIdsByTask[taskId] ?? conversationIds(conversations),
          threadId,
        ),
      },
      activeThreadByTask: {
        ...state.activeThreadByTask,
        [taskId]: threadId,
      },
    }));
  },

  switchConversation: async (taskId, threadId) => {
    const conversation = (get().conversationsByTask[taskId] ?? []).find(
      (item) => item.id === threadId,
    );
    if (!conversation) return;
    const navigationRevision = beginTaskBuilderNavigation();
    const alreadyActive = get().threadId === threadId;
    const segments = alreadyActive ? get().segments : await loadTaskBuilderSegments(threadId);
    if (!isCurrentTaskBuilderNavigation(navigationRevision)) return;
    set((state) => ({
      activeTaskId: taskId,
      hydratedTaskId: taskId,
      threadId,
      segments,
      error: alreadyActive ? state.error : null,
      activeThreadByTask: {
        ...state.activeThreadByTask,
        [taskId]: threadId,
      },
      openTabIdsByTask: {
        ...state.openTabIdsByTask,
        [taskId]: withOpenTab(
          state.openTabIdsByTask[taskId] ??
            conversationIds(state.conversationsByTask[taskId] ?? []),
          threadId,
        ),
      },
    }));
  },

  closeConversation: async (taskId, threadId, title) => {
    if (get().streamingThreadId === threadId) return;
    const conversations = get().conversationsByTask[taskId] ?? [];
    if (!conversations.some((item) => item.id === threadId)) return;
    const navigationRevision = beginTaskBuilderNavigation();
    const openTabs = openTabsForTask(get().openTabIdsByTask, conversations, taskId);
    const remainingOpen = openTabs.filter((id) => id !== threadId);
    const closingActive = get().threadId === threadId;
    let nextOpen = remainingOpen;
    let fallbackThreadId: string | null = null;
    let nextThreadId = closingActive
      ? (remainingOpen[Math.max(0, remainingOpen.length - 1)] ?? null)
      : get().threadId;
    let nextConversations = conversations;
    if (!nextThreadId) {
      const now = Date.now();
      nextThreadId = taskBuilderThreadId(taskId, makeSessionId());
      fallbackThreadId = nextThreadId;
      await ensureTaskBuilderThread(nextThreadId, title);
      if (!isCurrentTaskBuilderNavigation(navigationRevision)) {
        await deleteHiddenBuilderThread(nextThreadId);
        return;
      }
      nextConversations = [
        ...conversations,
        {
          id: nextThreadId,
          title: defaultConversationTitle(conversations.length + 1),
          createdAt: now,
          updatedAt: now,
        },
      ];
      nextOpen = [nextThreadId];
    }
    const segments = closingActive ? await loadTaskBuilderSegments(nextThreadId) : get().segments;
    if (!isCurrentTaskBuilderNavigation(navigationRevision)) {
      if (fallbackThreadId) await deleteHiddenBuilderThread(fallbackThreadId);
      return;
    }
    set((state) => ({
      threadId: closingActive ? nextThreadId : state.threadId,
      segments,
      error: closingActive ? null : state.error,
      conversationsByTask: {
        ...state.conversationsByTask,
        [taskId]: nextConversations,
      },
      openTabIdsByTask: {
        ...state.openTabIdsByTask,
        [taskId]: nextOpen,
      },
      activeThreadByTask: {
        ...state.activeThreadByTask,
        [taskId]: closingActive ? nextThreadId : state.activeThreadByTask[taskId],
      },
    }));
  },

  reorderConversation: (taskId, dragId, targetId, placement) => {
    set((state) => {
      const conversations = state.conversationsByTask[taskId] ?? [];
      const current = state.openTabIdsByTask[taskId] ?? conversationIds(conversations);
      const from = current.findIndex((id) => id === dragId);
      const target = current.findIndex((id) => id === targetId);
      if (from < 0 || target < 0 || from === target) return {};
      const next = [...current];
      const [moved] = next.splice(from, 1);
      let insertAt = next.findIndex((id) => id === targetId);
      if (placement === "after") insertAt += 1;
      next.splice(insertAt, 0, moved);
      return {
        openTabIdsByTask: {
          ...state.openTabIdsByTask,
          [taskId]: next,
        },
      };
    });
  },

  deleteTaskConversations: async (taskId) => {
    const ids = new Set([
      taskBuilderThreadId(taskId),
      ...(get().conversationsByTask[taskId] ?? []).map((item) => item.id),
    ]);
    await Promise.all(
      [...ids].map((id) =>
        invokeCmd(CMD.THREAD_DELETE, {
          id,
          scopeToken: requireAccountScopeToken(),
        }).catch(() => undefined),
      ),
    );
    set((state) => {
      const conversationsByTask = { ...state.conversationsByTask };
      const activeThreadByTask = { ...state.activeThreadByTask };
      const openTabIdsByTask = { ...state.openTabIdsByTask };
      delete conversationsByTask[taskId];
      delete activeThreadByTask[taskId];
      delete openTabIdsByTask[taskId];
      return {
        conversationsByTask,
        activeThreadByTask,
        openTabIdsByTask,
        ...(state.activeTaskId === taskId
          ? {
              activeTaskId: null,
              hydratedTaskId: null,
              threadId: null,
              segments: [],
            }
          : {}),
      };
    });
  },
});
