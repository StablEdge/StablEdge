/**
 * 标签组 / 下拉测试的组件夹具：与 ConversationTabs 相同的接线（useMasterSlaveTabs + WorkspaceTabBar，
 * 标签栏外落点走 conversationTabChatDrop），外面包一层对话栏、对话区和输入框落点。
 */
import { useChatStore } from "../../../stores/chatStore";
import { DEFAULT_CHAT_GROUP_ID } from "../../../stores/chatActions/chatGroupActions";
import { WorkspaceTabBar, type WorkspaceTabItem } from "../../../shared/ui/WorkspaceTabBar";
import {
  onConversationTabDragEnd,
  onConversationTabDragMove,
} from "../tab-drag/conversationTabChatDrop";
import { useMasterSlaveTabs } from "./useMasterSlaveTabs";
import { externalDrop } from "./slaveMenuTestLayout";

export function TabsHarness() {
  const tabIds = useChatStore((s) => s.openTabIds);
  const activeId = useChatStore((s) => s.activeThreadId);
  const tabItems: WorkspaceTabItem[] = tabIds.map((id) => ({
    id,
    title: `对话 ${id}`,
    active: id === activeId,
  }));
  const ms = useMasterSlaveTabs({
    groupId: DEFAULT_CHAT_GROUP_ID,
    tabIds,
    activeId,
    tabItems,
    reorderTab: useChatStore.getState().reorderTab,
    closeTabInGroup: useChatStore.getState().closeTabInGroup,
  });
  return (
    <div data-chat-group={DEFAULT_CHAT_GROUP_ID}>
      <WorkspaceTabBar
        tabs={ms.tabs}
        onSelect={useChatStore.getState().switchThread}
        onClose={ms.onClose}
        onReorder={ms.onReorder}
        merge={ms.merge}
        tabRunWrapper={ms.tabRunWrapper}
        onExternalDragMove={(_id, x, y) => onConversationTabDragMove(x, y)}
        onExternalDrop={externalDrop}
        onExternalDragEnd={onConversationTabDragEnd}
        closeTitle="关闭"
      />
      <div data-testid="pane-body" />
      <div data-testid="composer" data-local-file-dropzone="" />
    </div>
  );
}
