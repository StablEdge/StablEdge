import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { tTasks } from "../../../i18n/t";
import { PERSIST_KEY } from "../../../platform/storage";
import { scopedPersistStorage } from "../../../platform/scopedStorage";
import { readFloatingWindowViewport } from "../../../shared/ui/overlay";
import { TASK_BUILDER_MAX_TEST_RUNS, TASK_BUILDER_PANEL } from "../constants";
import {
  restoreTaskBuilderFloating,
  TASK_BUILDER_FLOATING_DEFAULT_SIZE,
} from "./taskBuilderFloating";
import { beginTaskBuilderNavigation, taskBuilderAttentionPatch } from "./taskBuilderConversations";
import {
  clearLatestHydrationTask,
  createConversationActions,
} from "./taskBuilderConversationActions";
import { createSendActions } from "./taskBuilderSendActions";
import type { TaskBuilderStoreState } from "./taskBuilderStoreTypes";

export type { TaskBuilderConversation } from "./taskBuilderConversations";
export { resetTaskBuilderRuntimeState } from "./taskBuilderConversationActions";

export const useTaskBuilderStore = create<TaskBuilderStoreState>()(
  persist(
    (set, get) => ({
      open: false,
      panelMode: "docked",
      floatingPosition: null,
      floatingSize: { ...TASK_BUILDER_FLOATING_DEFAULT_SIZE },
      dockedWidth: TASK_BUILDER_PANEL.defaultWidth,
      conversationsByTask: {},
      openTabIdsByTask: {},
      activeThreadByTask: {},
      activeTaskId: null,
      hydratedTaskId: null,
      threadId: null,
      streamId: null,
      segments: [],
      streaming: false,
      streamingThreadId: null,
      streamingTurnId: null,
      error: null,
      pendingQuestion: null,
      pendingApproval: null,
      shellPolicy: "always",
      modelKey: "",
      enableThinking: true,
      effortByModel: {},
      lastRun: null,
      testRunCount: 0,
      operationHandler: null,

      setOpen: (open) => set({ open }),
      setPanelMode: (panelMode) => set({ panelMode }),
      setFloatingPosition: (floatingPosition) => set({ floatingPosition }),
      setFloatingSize: (floatingSize) => set({ floatingSize }),
      setDockedWidth: (dockedWidth) =>
        set({
          dockedWidth: Math.min(
            TASK_BUILDER_PANEL.maxWidth,
            Math.max(TASK_BUILDER_PANEL.minWidth, dockedWidth),
          ),
        }),
      setShellPolicy: (shellPolicy) => set({ shellPolicy }),
      setModelKey: (modelKey) => set({ modelKey }),
      setEnableThinking: (enableThinking) => set({ enableThinking }),
      setModelEffort: (modelKey, effort) =>
        set((state) => ({
          modelKey,
          effortByModel: {
            ...state.effortByModel,
            [modelKey]: effort,
          },
        })),
      attachOperationHandler: (operationHandler) => set({ operationHandler }),
      focusStreamAttention: (taskId, threadId, segments) =>
        set((state) => {
          const patch = taskBuilderAttentionPatch(state, taskId, threadId, segments);
          if (!patch) return {};
          beginTaskBuilderNavigation();
          return patch;
        }),

      ...createConversationActions(set, get),

      ...createSendActions(set, get),

      reserveTestRun: () => {
        if (get().testRunCount >= TASK_BUILDER_MAX_TEST_RUNS) {
          throw new Error(tTasks("builder.errorTestLimit"));
        }
        set({ testRunCount: get().testRunCount + 1 });
      },
      setLastRun: (lastRun) => set({ lastRun }),
      clear: () =>
        set(() => {
          clearLatestHydrationTask();
          return {
            threadId: null,
            activeTaskId: null,
            hydratedTaskId: null,
            streamId: null,
            segments: [],
            streaming: false,
            streamingThreadId: null,
            streamingTurnId: null,
            error: null,
            pendingQuestion: null,
            pendingApproval: null,
            lastRun: null,
            testRunCount: 0,
          };
        }),
    }),
    {
      name: PERSIST_KEY.TASK_BUILDER_PREFERENCES_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({
        panelMode: state.panelMode,
        dockedWidth: state.dockedWidth,
        floatingPosition: state.floatingPosition,
        floatingSize: state.floatingSize,
        conversationsByTask: state.conversationsByTask,
        openTabIdsByTask: state.openTabIdsByTask,
        activeThreadByTask: state.activeThreadByTask,
        shellPolicy: state.shellPolicy,
        modelKey: state.modelKey,
        enableThinking: state.enableThinking,
        effortByModel: state.effortByModel,
      }),
      // 浮窗几何逐字段校验并按当前视口夹紧；其余字段沿用默认浅合并。
      merge: (persisted, current) => ({
        ...current,
        ...(persisted as Partial<TaskBuilderStoreState>),
        ...restoreTaskBuilderFloating(persisted, readFloatingWindowViewport()),
      }),
    },
  ),
);
