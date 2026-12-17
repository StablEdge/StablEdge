/**
 * 对话标签落在某条标签栏上：本栏照常排序，别的对话栏按「移栏 + 排到插入线处」处理。
 *
 * 每栏标签栏的 barId 带 `chat-group:` 前缀（同终端 `terminalTabDrop`）。barId 各不相同后，
 * 拖动底座只在本栏进入「设为主从」合并态、下拉行只认本栏落点，跨栏误合并自然屏蔽。
 * 落在编辑器 / 终端等非对话标签栏上不处理。
 */
import type { TabReorderPlacement } from "../../../shared/ui/WorkspaceTabBar";
import { placeCapsuleInGroup } from "../master-slave/capsulePlacement";

export const CHAT_TAB_BAR_PREFIX = "chat-group:";

export function chatTabBarId(groupId: string): string {
  return `${CHAT_TAB_BAR_PREFIX}${groupId}`;
}

export function groupIdOfChatTabBar(barId: string): string | null {
  return barId.startsWith(CHAT_TAB_BAR_PREFIX) ? barId.slice(CHAT_TAB_BAR_PREFIX.length) : null;
}

export interface ConversationTabBarDrop {
  dragId: string;
  /** 被拖标签所在的栏。 */
  sourceGroupId: string;
  targetBarId: string;
  /** null 表示落在该栏空白末尾。 */
  targetId: string | null;
  placement: TabReorderPlacement;
  /** 本栏排序（即 useMasterSlaveTabs 的 onReorder），行为与没有跨栏时完全一样。 */
  reorderInPlace: (dragId: string, targetId: string, placement: TabReorderPlacement) => void;
}

/**
 * 跨栏：普通标签 / 从对话只移它自己；拖主对话时原栏里开着的从对话整组随行、关系不变
 * （用户 Q-41，见测试）。原栏被移空时 `moveThreadToGroup` 关掉该栏。
 */
export function dropConversationTabOnBar(drop: ConversationTabBarDrop): void {
  const { dragId, sourceGroupId, targetBarId, targetId, placement } = drop;
  const targetGroupId = groupIdOfChatTabBar(targetBarId);
  if (targetGroupId === null) return;
  if (targetGroupId === sourceGroupId) {
    if (targetId !== null && targetId !== dragId) drop.reorderInPlace(dragId, targetId, placement);
    return;
  }
  placeCapsuleInGroup(sourceGroupId, targetGroupId, dragId, targetId, placement);
}
