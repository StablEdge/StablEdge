/**
 * 对话标签栏的整套拖拽接线（交给 WorkspaceTabBar）：带前缀的 barId、落在标签栏上的排序 / 跨栏、
 * 标签栏之外先认输入框引用、再认栏边缘分屏。ConversationTabs 只把本栏 id、本栏排序与标题解析交进来。
 */
import type { TabReorderPlacement } from "../../../shared/ui/WorkspaceTabBar";
import { chatTabBarId, dropConversationTabOnBar } from "./conversationTabBarDrop";
import {
  onConversationTabDragEnd,
  onConversationTabDragMove,
  onConversationTabDrop,
} from "./conversationTabChatDrop";
import {
  clearConversationTabEdge,
  dropConversationTabOnEdge,
  trackConversationTabEdge,
} from "../split-layout/chatPaneEdgeDrop";

export interface ConversationTabDragInput {
  groupId: string;
  reorderInPlace: (dragId: string, targetId: string, placement: TabReorderPlacement) => void;
  /** 引用 chip 的标题：下拉里拖出的协作对话可能还没开成标签，由调用方按对话列表兜底。 */
  titleOf: (id: string) => string;
}

export function conversationTabDragProps({
  groupId,
  reorderInPlace,
  titleOf,
}: ConversationTabDragInput) {
  return {
    tabBarId: chatTabBarId(groupId),
    onTabBarDrop: (
      dragId: string,
      targetBarId: string,
      targetId: string | null,
      placement: TabReorderPlacement,
    ) =>
      dropConversationTabOnBar({
        dragId,
        sourceGroupId: groupId,
        targetBarId,
        targetId,
        placement,
        reorderInPlace,
      }),
    onExternalDragMove: (id: string, x: number, y: number) => {
      onConversationTabDragMove(x, y);
      trackConversationTabEdge(id, groupId, x, y);
    },
    onExternalDrop: (id: string, x: number, y: number) =>
      onConversationTabDrop(id, titleOf(id), x, y) || dropConversationTabOnEdge(id, groupId, x, y),
    onExternalDragEnd: () => {
      onConversationTabDragEnd();
      clearConversationTabEdge();
    },
  };
}
