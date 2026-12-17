/**
 * Chat 域 zustand store。
 *
 * P7-2 拆分后本文件只承担"状态形状装配 + actions 组合"：
 * - 初始 state 字段；
 * - 通过 `chatActions/*` 工厂注入会话 / 发送 / HITL / 方案与分支 actions；
 * - 维持 `chatStore` 这条历史 import 路径不变（下游 `useChatStore` /
 *   `buildRenderTurns` / `ChatState` 类型 re-export 一律保留）。
 *
 * 与原文件的差异仅是物理拆分；wire shape、stream id 语义、单飞 stream
 * 监听与持久化时序均完全一致。
 */
import { create, type StateCreator } from "zustand";

export type {
  Thread,
  ChatMode,
  UiChatMode,
  PlanTodo,
  TodoItem,
  StoredPlan,
  WorkerInfo,
  WorkerGroupData,
  SegmentRole,
  SegmentType,
  ChatSegment,
  SendMessageOptions,
  RenderTurn,
  AgentFileOutput,
} from "../entities/chat/types";
// P6 评审深修第二轮：`ChatState` 从 entities 迁回 stores 层；本 store 通过
// re-export 维持下游 `import { ChatState } from "../stores/chatStore"` 历史
// 路径不变。
export type { ChatState } from "./chatState";

import type { ChatState } from "./chatState";

import {
  buildRenderTurns,
  buildRenderTurnsIncremental,
  reuseUnchangedRenderTurns,
} from "./renderTurns";
import { createThreadActions } from "./chatActions/threadActions";
import {
  traceUnattributedActiveChange,
  withGroupFocusLog,
  withThreadSwitchLog,
} from "./chatActions/threadSwitchLog";
import { createSendActions } from "./chatActions/sendActions";
import { createHitlActions } from "./chatActions/hitlActions";
import { createPlanActions } from "./chatActions/planActions";
import { createSetThreadWorkspace } from "./chatActions/threadWorkspaceAction";
import { createChatGroupActions, initialChatGroups } from "./chatActions/chatGroupActions";
import { onThreadSaveFailed } from "./chatPersistence";
import { onThreadSaveBlocked } from "./chatSaveBlocked";
import { isThreadHydrating } from "./chatActions/threadHydrateAction";
import { hasThreadSaveNotice, unsavedContentNoticePatch } from "./chatActions/unsavedContentNotice";
import { writeConversationTabs } from "./chatTabsPersistence";
import { createTabPinActions } from "./chatActions/tabPinActions";
import { interruptedPatchOnStreamStart } from "./chatActions/threadAttention";
import { createDabErrorDetail } from "../entities/errors";
import { THREAD_SAVE_ERROR_CODE } from "../features/chat/render-window/pageContract";
import { createChatErrorNoticeLogger } from "../features/chat/errors/logChatErrorNotice";
import { withErrorNotice } from "../features/chat/errors/errorNoticeFactory";
import { createErrorNoticeSync } from "../features/chat/errors/errorNoticeSync";
import { recordVisibleChange } from "../features/chat/tab-idle/tabViewClock";
import { withNotifyHold } from "./chatNotifyHold";

export { buildRenderTurns, buildRenderTurnsIncremental, reuseUnchangedRenderTurns };

const createChatState: StateCreator<ChatState> = (set, get) => ({
  threads: [],
  activeThreadId: null,
  openTabIds: [],
  pinnedTabIds: [],
  ...initialChatGroups(),
  subagentTabs: {},
  segmentsByThread: {},
  renderPagesByThread: {},
  hydratedRevisionByThread: {},
  messageLoadStatusByThread: {},
  fileOutputsByThread: {},
  contextUsageByThread: {},
  streamingByThread: {},
  isStreaming: false,
  currentStreamingTurnId: null,
  statusTextByThread: {},
  statusText: null,
  errorNoticeByThread: {},
  completedUnreadThreadIds: [],
  interruptedThreadIds: [],
  modeByThread: {},
  explicitModeByThread: {},
  pendingModeBoundaryByThread: {},
  stagedModeByThread: {},
  modeTransitioningByThread: {},
  _loaded: false,
  draftWorkspaceUuid: null,

  dismissErrorNotice: (threadId) =>
    set((state) => {
      if (!state.errorNoticeByThread[threadId]) return {};
      const errorNoticeByThread = { ...state.errorNoticeByThread };
      delete errorNoticeByThread[threadId];
      return { errorNoticeByThread };
    }),

  ...withThreadSwitchLog(createThreadActions(set, get), get),
  ...createSendActions(set, get),
  ...createHitlActions(set, get),
  ...createPlanActions(set, get),
  setThreadWorkspace: createSetThreadWorkspace(set, get),
  ...withGroupFocusLog(createChatGroupActions(set, get), get),
  ...createTabPinActions(set, get),
});

// 看不见的对话的流帧暂缓通知订阅者（Q-286 1c，见 chatNotifyHold）。
export const useChatStore = create<ChatState>()(withNotifyHold(createChatState));

useChatStore.subscribe((state, previous) => {
  if (
    state._loaded === previous._loaded &&
    state.openTabIds === previous.openTabIds &&
    state.activeThreadId === previous.activeThreadId &&
    state.chatGroups === previous.chatGroups &&
    state.focusedChatGroupId === previous.focusedChatGroupId &&
    state.pinnedTabIds === previous.pinnedTabIds
  ) {
    return;
  }
  writeConversationTabs(state);
});

// 发送、续跑、恢复宿主活动流都会写 streamingByThread：任一对话开始新一轮，它的中断红点作废。
useChatStore.subscribe((state, previous) => {
  const patch = interruptedPatchOnStreamStart(state, previous);
  if (patch) useChatStore.setState(patch);
});

// 「关闭空闲对话」的最近查看时间：可见集合一变就打时间戳。
useChatStore.subscribe((state, previous) => recordVisibleChange(state, previous));

// [thread-switch] 兜底：activeThreadId 变了却不在任何已包入口内时记一条（只记日志，见 threadSwitchLog）。
useChatStore.subscribe(traceUnattributedActiveChange);

const logChatErrorNotices = createChatErrorNoticeLogger();
useChatStore.subscribe((state, previous) => {
  logChatErrorNotices(state.errorNoticeByThread, previous.errorNoticeByThread);
});

const syncErrorNotices = createErrorNoticeSync();
useChatStore.subscribe((state, previous) => {
  syncErrorNotices(state.errorNoticeByThread, previous.errorNoticeByThread);
});

onThreadSaveFailed((threadId) => {
  const detail = createDabErrorDetail(
    THREAD_SAVE_ERROR_CODE,
    "对话保存失败，最新内容尚未写入；再次发送时会自动补存",
    { retryable: false },
  );
  useChatStore.setState((state) => {
    const hydratedRevisionByThread = { ...state.hydratedRevisionByThread };
    delete hydratedRevisionByThread[threadId];
    return {
      hydratedRevisionByThread,
      errorNoticeByThread: withErrorNotice(state.errorNoticeByThread, { threadId, detail }),
    };
  });
});

// 未水合对话的保存被拦：内容只在内存里，挂「有未落盘内容」的错误条。完整水合正在跑时不提示：
// 它完成后会合并并补存；失败由发起方自己提示（如 streamRecoveryHydrate）。
onThreadSaveBlocked((threadId) => {
  if (isThreadHydrating(threadId)) return;
  // 已挂着就不调 setState：补丁是 {} 也会通知全部订阅方，流式期间每个节流窗口都会多一次。
  if (hasThreadSaveNotice(useChatStore.getState(), threadId)) return;
  useChatStore.setState((state) => unsavedContentNoticePatch(state, threadId));
});
