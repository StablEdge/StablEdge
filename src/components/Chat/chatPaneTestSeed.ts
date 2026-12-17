/**
 * 分栏对话区组件测试共用的 store 种子：第一栏为聚焦栏（其标签即 `openTabIds`），
 * 其余栏写进 `chatGroups`；所有对话都按「已加载、无消息」处理，切换时不触发加载。
 */
import { useChatStore } from "../../stores/chatStore";
import { chatGroupActiveId, chatGroupTabs } from "../../stores/chatActions/chatGroupActions";

export interface PaneSeed {
  id: string;
  tabIds: string[];
  activeId: string | null;
}

export function seedChatPanes(panes: readonly PaneSeed[], threadIds: readonly string[]) {
  const [focused] = panes;
  useChatStore.setState({
    _loaded: true,
    threads: threadIds.map((id) => ({
      id,
      title: `T-${id}`,
      createdAt: 1,
      updatedAt: 1,
      workspaceUuid: null,
    })),
    subagentTabs: {},
    openTabIds: focused.tabIds,
    activeThreadId: focused.activeId,
    chatGroups: panes.map((pane, index) =>
      index === 0 ? { id: pane.id, tabIds: [], activeId: null } : { ...pane },
    ),
    focusedChatGroupId: focused.id,
    streamingByThread: {},
    completedUnreadThreadIds: [],
    pinnedTabIds: [],
    segmentsByThread: {},
    renderPagesByThread: Object.fromEntries(
      threadIds.map((id) => [id, { segments: [], hasMoreBefore: false } as never]),
    ),
    messageLoadStatusByThread: Object.fromEntries(threadIds.map((id) => [id, "loaded" as const])),
  });
}

/** 某栏当前的标签与活动对话（聚焦栏读 `openTabIds`，其余读 `chatGroups`）。 */
export function paneState(groupId: string) {
  const s = useChatStore.getState();
  return { tabIds: chatGroupTabs(s, groupId), activeId: chatGroupActiveId(s, groupId) };
}
