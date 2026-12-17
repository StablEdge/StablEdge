/**
 * 对话区分栏：对话区可左右并排多栏，每栏各有一组标签与自己的当前对话。
 *
 * 聚焦栏的标签与当前对话**就是** `openTabIds` / `activeThreadId`——全局那一套会话动作
 * （新建、切换、关闭、删除、发送）原样作用于聚焦栏，无需知道分栏存在。其余栏的状态
 * 存在 `chatGroups` 里；聚焦切换时把旧栏写回、把新栏换入。因此聚焦栏在 `chatGroups`
 * 里的那一条是过期快照，读取一律走 {@link chatGroupTabs} / {@link chatGroupActiveId}。
 *
 * 在哪栏点，就在哪栏显示：点某栏自己的标签走 `selectTabInGroup`，先聚焦该栏再在该栏激活。
 *
 * 跨栏去重：同一条对话已在另一栏打开时，从侧栏、历史、搜索、Fork、产物、待改提示等入口
 * 打开它，一律聚焦到已有的那一栏并在那里激活，不在当前栏再加标签。这些入口都经由
 * `switchThread`，由它开头调 {@link focusHoldingGroup} 统一收口，入口自己不再判断。
 * 例外：点的是本栏自己的标签时就在本栏激活；同一对话同时开在两栏（历史遗留数据）时，
 * 点哪栏就激活哪栏，另一栏不动——这两种情况聚焦栏已含该标签，收口直接放行。
 *
 * 拖到指定栏是另一个例外：标签组下拉里的从对话拖到某栏标签栏 / 对话区、点胶囊里的
 * 占位，用户明确指定了落点，走 `moveThreadToGroup`：从其它栏移出、在落点栏打开并激活（插入线
 * 排序由调用方随后照常做）。原栏被移空时与关掉最后一个标签一样关掉该栏。
 */
import type { ChatGroup, ChatState } from "../chatState";
import { useWorkspaceStore } from "../workspaceStore";
import { deriveActiveStreamMirror } from "./streamingState";
import { closeAgentTerminalsOnTabClose } from "./agentTerminalCleanup";
import type { ChatGet, ChatSet } from "./actionTypes";
import { withoutPin } from "./tabPinActions";
import { planEmptyThreadDiscard } from "./emptyThreadCloseAction";
import { THREAD_SWITCH_REASON } from "./threadSwitchLog";

export const DEFAULT_CHAT_GROUP_ID = "chat-group-0";
/** 超过三栏时每栏已放不下输入框与标签栏。 */
export const CHAT_GROUPS_MAX = 3;

const EMPTY_TAB_IDS: string[] = [];

let groupSeq = 0;
export function nextChatGroupId(): string {
  groupSeq += 1;
  return `chat-group-${Date.now()}-${groupSeq}`;
}

export function initialChatGroups(): Pick<ChatState, "chatGroups" | "focusedChatGroupId"> {
  return {
    chatGroups: [{ id: DEFAULT_CHAT_GROUP_ID, tabIds: [], activeId: null }],
    focusedChatGroupId: DEFAULT_CHAT_GROUP_ID,
  };
}

export function chatGroupTabs(state: ChatState, groupId: string): string[] {
  if (state.focusedChatGroupId === groupId) return state.openTabIds;
  return state.chatGroups.find((group) => group.id === groupId)?.tabIds ?? EMPTY_TAB_IDS;
}

export function chatGroupActiveId(state: ChatState, groupId: string): string | null {
  if (state.focusedChatGroupId === groupId) return state.activeThreadId;
  return state.chatGroups.find((group) => group.id === groupId)?.activeId ?? null;
}

/** 当前在任一栏里可见的对话；后台完成提示不该打给正摆在屏幕上的对话。 */
export function visibleChatThreadIds(state: ChatState): string[] {
  const others = (state.chatGroups ?? []).flatMap((group) =>
    group.id !== state.focusedChatGroupId && group.activeId ? [group.activeId] : [],
  );
  return state.activeThreadId ? [state.activeThreadId, ...others] : others;
}

/**
 * 跨栏去重的收口：`threadId` 不在聚焦栏、却已开在另一栏时，先把焦点切过去，
 * 调用方随后的激活就落在那一栏，聚焦栏不会多出重复标签。
 */
export function focusHoldingGroup(get: ChatGet, threadId: string): void {
  const state = get();
  if (state.openTabIds.includes(threadId) || state.activeThreadId === threadId) return;
  const holder = (state.chatGroups ?? []).find(
    (group) =>
      group.id !== state.focusedChatGroupId &&
      (group.tabIds.includes(threadId) || group.activeId === threadId),
  );
  if (holder) state.focusChatGroup(holder.id);
}

/** 与 switchThread 同一套补载判定：没有分页、上次失败、或有消息却是空页。 */
function loadIfMissing(get: ChatGet, threadId: string): void {
  const state = get();
  const renderPage = state.renderPagesByThread?.[threadId];
  const loadStatus = state.messageLoadStatusByThread[threadId];
  const msgCount = state.threads.find((t) => t.id === threadId)?.msgCount ?? 0;
  if (loadStatus === "loading") return;
  if (
    renderPage === undefined ||
    loadStatus === "failed" ||
    (renderPage.segments.length === 0 && msgCount > 0)
  ) {
    void state.loadMessages(threadId);
  }
}

/** 把聚焦栏的实时状态写回它在 `chatGroups` 里的条目。 */
function snapshotFocused(state: ChatState): ChatGroup[] {
  return state.chatGroups.map((group) =>
    group.id === state.focusedChatGroupId
      ? { ...group, tabIds: state.openTabIds, activeId: state.activeThreadId }
      : group,
  );
}

/** 删除对话时同步清理非聚焦栏；聚焦栏由 `deleteThread` 自己处理。 */
export function withoutThreadInGroups(state: ChatState, threadId: string): ChatGroup[] {
  return (state.chatGroups ?? []).map((group) => {
    if (group.id === state.focusedChatGroupId || !group.tabIds.includes(threadId)) return group;
    const tabIds = group.tabIds.filter((id) => id !== threadId);
    return {
      ...group,
      tabIds,
      activeId: group.activeId === threadId ? (tabIds[0] ?? null) : group.activeId,
    };
  });
}

export interface ChatGroupActionsSlice {
  focusChatGroup: ChatState["focusChatGroup"];
  selectTabInGroup: ChatState["selectTabInGroup"];
  moveThreadToGroup: ChatState["moveThreadToGroup"];
  moveThreadToNewGroup: ChatState["moveThreadToNewGroup"];
  splitChatGroup: ChatState["splitChatGroup"];
  closeChatGroup: ChatState["closeChatGroup"];
  closeTabInGroup: ChatState["closeTabInGroup"];
}

export function createChatGroupActions(set: ChatSet, get: ChatGet): ChatGroupActionsSlice {
  const focus = (groupId: string) => {
    const state = get();
    if (state.focusedChatGroupId === groupId) return;
    const target = state.chatGroups.find((group) => group.id === groupId);
    if (!target) return;
    set((s) => ({
      chatGroups: snapshotFocused(s),
      focusedChatGroupId: groupId,
      openTabIds: target.tabIds,
      activeThreadId: target.activeId,
      ...deriveActiveStreamMirror(s.streamingByThread, target.activeId),
    }));
    // 换入的栏走一遍 switchThread：同步文件工作区、清未读、按需补载消息。
    if (target.activeId) {
      get().switchThread(target.activeId, THREAD_SWITCH_REASON.GROUP_FOCUS);
    } else {
      void useWorkspaceStore.getState().syncForThread(get().draftWorkspaceUuid);
    }
  };

  /** 关掉一栏；只剩一栏或找不到时什么都不做，返回 false。 */
  const close = (groupId: string): boolean => {
    const state = get();
    if (state.chatGroups.length <= 1) return false;
    const index = state.chatGroups.findIndex((group) => group.id === groupId);
    if (index < 0) return false;
    if (state.focusedChatGroupId === groupId) {
      const neighbor = state.chatGroups[index + 1] ?? state.chatGroups[index - 1];
      focus(neighbor.id);
    }
    set((s) => ({ chatGroups: s.chatGroups.filter((group) => group.id !== groupId) }));
    return true;
  };

  const moveThreadToGroup: ChatState["moveThreadToGroup"] = (groupId, threadId) => {
    const groups = snapshotFocused(get());
    if (!groups.some((group) => group.id === groupId)) return;
    const reselected: string[] = [];
    const kept = groups.flatMap((group) => {
      const index = group.tabIds.indexOf(threadId);
      if (group.id === groupId || index < 0) return [group];
      const tabIds = group.tabIds.filter((id) => id !== threadId);
      if (tabIds.length === 0) return [];
      if (group.activeId !== threadId) return [{ ...group, tabIds }];
      const activeId = tabIds[Math.min(index, tabIds.length - 1)];
      reselected.push(activeId);
      return [{ ...group, tabIds, activeId }];
    });
    const target = kept.find((group) => group.id === groupId)!;
    set((s) => ({
      chatGroups: kept,
      focusedChatGroupId: groupId,
      openTabIds: target.tabIds,
      activeThreadId: target.activeId,
      ...deriveActiveStreamMirror(s.streamingByThread, target.activeId),
    }));
    // 别栏已不含它，去重收口放行，激活落在目标栏。
    get().switchThread(threadId);
    // 原栏改选的对话不走 switchThread：消息还没加载（启动恢复后没打开过）时在这里补载。
    for (const id of reselected) loadIfMissing(get, id);
  };

  return {
    focusChatGroup: focus,

    selectTabInGroup: (groupId, threadId) => {
      // 点的是这一栏的标签：先让这一栏成为聚焦栏，激活就落在它身上（见头注释）。
      focus(groupId);
      get().switchThread(threadId, THREAD_SWITCH_REASON.TAB);
    },

    moveThreadToGroup,

    moveThreadToNewGroup: (threadId, groupId, index) => {
      const groups = snapshotFocused(get());
      if (groups.length >= CHAT_GROUPS_MAX || groups.some((group) => group.id === groupId)) {
        return false;
      }
      if (!groups.some((group) => group.tabIds.includes(threadId))) return false;
      const at = Math.max(0, Math.min(index, groups.length));
      groups.splice(at, 0, { id: groupId, tabIds: [], activeId: null });
      set({ chatGroups: groups });
      // 空栏先占位，再走同一套移栏：原栏移空即关、改选补载、在新栏激活。
      moveThreadToGroup(groupId, threadId);
      return true;
    },

    splitChatGroup: (moveThreadId) => {
      const state = get();
      if (state.chatGroups.length >= CHAT_GROUPS_MAX) return null;
      if (moveThreadId) {
        // 把聚焦栏里的这条对话挪到右侧新栏；原栏只剩它一条时挪走会留下空栏，不做。
        if (!state.openTabIds.includes(moveThreadId) || state.openTabIds.length <= 1) return null;
        state.closeTab(moveThreadId);
        const id = nextChatGroupId();
        const index = get().chatGroups.findIndex((group) => group.id === get().focusedChatGroupId);
        const chatGroups = snapshotFocused(get());
        chatGroups.splice(index + 1, 0, { id, tabIds: [moveThreadId], activeId: moveThreadId });
        set({ chatGroups });
        focus(id);
        return id;
      }
      const activeThread = state.threads.find((t) => t.id === state.activeThreadId);
      const workspaceUuid =
        activeThread?.workspaceUuid ??
        (state.activeThreadId ? state.subagentTabs[state.activeThreadId]?.workspaceUuid : null) ??
        state.draftWorkspaceUuid;
      const id = nextChatGroupId();
      const index = state.chatGroups.findIndex((group) => group.id === state.focusedChatGroupId);
      const chatGroups = snapshotFocused(state);
      chatGroups.splice(index + 1, 0, { id, tabIds: [], activeId: null });
      set((s) => ({
        chatGroups,
        focusedChatGroupId: id,
        openTabIds: [],
        activeThreadId: null,
        ...deriveActiveStreamMirror(s.streamingByThread, null),
      }));
      // 新栏直接建一条真对话：草稿态是全局单份，两栏同时是草稿会互相串。
      get().createThread(workspaceUuid ?? null);
      return id;
    },

    closeChatGroup: (groupId) => {
      // 关整栏等于关掉栏里每个标签，收尾与 closeTabInGroup 相同：收 Agent 终端、删没聊过的
      // 空对话（Q349 当初漏了这个入口，「向右分栏」新建的空对话点栏右上角 × 就一直留在侧栏）。
      // 空对话判定要在关栏之前做；收尾只在真关掉之后做，只剩一栏关不掉时什么都不动。
      const state = get();
      const ids = new Set(chatGroupTabs(state, groupId));
      const activeId = chatGroupActiveId(state, groupId);
      if (activeId) ids.add(activeId);
      const discards = [...ids].flatMap((id) => {
        const discard = planEmptyThreadDiscard(get, groupId, id);
        return discard ? [discard] : [];
      });
      if (!close(groupId)) return;
      const { streamingByThread } = get();
      for (const id of ids) closeAgentTerminalsOnTabClose(id, Boolean(streamingByThread[id]));
      for (const discard of discards) void discard();
    },

    closeTabInGroup: (groupId, threadId) => {
      // 用户关闭对话标签（拆栏挪标签也走 closeTab，那不算关闭，所以收尾放在这里）。
      closeAgentTerminalsOnTabClose(threadId, Boolean(get().streamingByThread[threadId]));
      // 没聊过的空对话关掉即删（Q349）；草稿、前置要在关之前看，删在关完之后。
      const discard = planEmptyThreadDiscard(get, groupId, threadId);
      const pinnedTabIds = get().pinnedTabIds ?? [];
      if (pinnedTabIds.includes(threadId))
        set({ pinnedTabIds: withoutPin(pinnedTabIds, threadId) });
      focus(groupId);
      const state = get();
      if (state.chatGroups.length > 1 && state.openTabIds.length <= 1) close(groupId);
      else state.closeTab(threadId);
      if (discard) void discard();
    },
  };
}
