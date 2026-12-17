/**
 * 本窗口「打开着」哪些对话，以及把某条对话从本窗口摘掉。
 *
 * 「打开」= 出现在本窗口任一分栏的标签里，含各栏当前对话（子代理隐藏标签同 id 也算）。
 * 摘标签只动标签：不走 `closeTabInGroup` / 带标签的 `closeChatGroup`——那两条会收 Agent
 * 终端、删没聊过的空对话（emptyThreadCloseAction），而这里的对话只是换到了别的窗口。
 */
import { useChatStore } from "../../stores/chatStore";
import type { ChatState } from "../../stores/chatState";
import { chatGroupActiveId, chatGroupTabs } from "../../stores/chatActions/chatGroupActions";

/** 本窗口各栏打开的对话 id（去重、排序，便于比较）。 */
export function openThreadIdsHere(state: ChatState): string[] {
  const ids = new Set<string>(state.openTabIds);
  if (state.activeThreadId) ids.add(state.activeThreadId);
  for (const group of state.chatGroups ?? []) {
    for (const id of chatGroupTabs(state, group.id)) ids.add(id);
    const active = chatGroupActiveId(state, group.id);
    if (active) ids.add(active);
  }
  return [...ids].sort();
}

/** 非聚焦栏里摘掉它；被摘空的栏一并去掉（聚焦栏始终保留，不会一栏不剩）。 */
function withoutThreadInOtherGroups(state: ChatState, threadId: string): ChatState["chatGroups"] {
  return state.chatGroups.flatMap((group) => {
    if (group.id === state.focusedChatGroupId) return [group];
    if (!group.tabIds.includes(threadId) && group.activeId !== threadId) return [group];
    const index = Math.max(0, group.tabIds.indexOf(threadId));
    const tabIds = group.tabIds.filter((id) => id !== threadId);
    if (tabIds.length === 0) return [];
    const activeId =
      group.activeId === threadId ? tabIds[Math.min(index, tabIds.length - 1)] : group.activeId;
    return [{ ...group, tabIds, activeId }];
  });
}

/** 把对话从本窗口各栏摘掉（哪栏开着摘哪栏），不触发空对话丢弃。 */
export function closeThreadTabsHere(threadId: string): void {
  const before = useChatStore.getState();
  if (!openThreadIdsHere(before).includes(threadId)) return;
  useChatStore.setState((s) => ({
    chatGroups: withoutThreadInOtherGroups(s, threadId),
    pinnedTabIds: (s.pinnedTabIds ?? []).filter((id) => id !== threadId),
  }));
  const state = useChatStore.getState();
  if (!state.openTabIds.includes(threadId) && state.activeThreadId !== threadId) return;
  // 聚焦栏：closeTab 只关标签并改选相邻标签，不碰空对话丢弃。
  state.closeTab(threadId);
  const after = useChatStore.getState();
  // 聚焦栏被关空且还有别的栏：与关掉最后一个标签一样收掉这栏（栏已空，不会丢弃任何对话）。
  if (after.openTabIds.length === 0 && !after.activeThreadId && after.chatGroups.length > 1) {
    after.closeChatGroup(after.focusedChatGroupId);
  }
}
