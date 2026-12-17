/**
 * 对话标签拖到某栏的四条边：在那一侧新开一栏，把标签（主对话连同开着的从对话）移进去。
 *
 * 落点判定与编辑器 / 终端共用 `paneDropEdgeAt`（`elementFromPoint` + 栏元素上的
 * `data-chat-group`）；标签栏上不算（交给标签栏插入），输入框优先（引用 chip），中心不算
 * （只认标签栏，拖到对话区不移栏）。已达栏数上限时不分屏；在本栏边上分屏时，本栏须留得下
 * 别的标签，否则会分出一个与原栏一模一样的栏、原栏变空。
 *
 * 先写布局树、再动 chatStore：两者同一事件里同步更新，渲染时树已含新栏的位置。
 */
import { useChatStore } from "../../../stores/chatStore";
import {
  CHAT_GROUPS_MAX,
  chatGroupTabs,
  nextChatGroupId,
} from "../../../stores/chatActions/chatGroupActions";
import { WORKSPACE_DROP_EDGE } from "../../../stores/workspaceLayoutTree";
import { isOverChatDropzone } from "../../../platform/localFileDrag";
import { paneDropEdgeAt } from "../../../shared/ui/paneDropZone";
import { carryOpenSlaves, openSlavesIn } from "../master-slave/capsulePlacement";
import {
  currentChatGroupIds,
  useChatSplitLayoutStore,
  type ChatPaneDropTarget,
} from "./chatSplitLayoutStore";
import { insertIndexOf, reconcileChatLayout, splitChatLayout } from "./chatSplitTree";

export const CHAT_GROUP_ATTR = "data-chat-group";

function edgeTargetAt(
  dragId: string,
  sourceGroupId: string,
  x: number,
  y: number,
): ChatPaneDropTarget | null {
  if (isOverChatDropzone(x, y)) return null;
  const hit = paneDropEdgeAt(x, y, CHAT_GROUP_ATTR);
  if (!hit || hit.edge === WORKSPACE_DROP_EDGE.CENTER) return null;
  const state = useChatStore.getState();
  if (state.chatGroups.length >= CHAT_GROUPS_MAX) return null;
  const sourceTabs = chatGroupTabs(state, sourceGroupId);
  if (!sourceTabs.includes(dragId)) return null;
  if (hit.paneId === sourceGroupId) {
    const carried = new Set([dragId, ...openSlavesIn(sourceGroupId, dragId)]);
    if (sourceTabs.every((id) => carried.has(id))) return null;
  }
  return { groupId: hit.paneId, edge: hit.edge };
}

export function trackConversationTabEdge(
  dragId: string,
  sourceGroupId: string,
  x: number,
  y: number,
): void {
  useChatSplitLayoutStore.getState().setDropTarget(edgeTargetAt(dragId, sourceGroupId, x, y));
}

export function clearConversationTabEdge(): void {
  useChatSplitLayoutStore.getState().setDropTarget(null);
}

/** 松手：落在某栏边上则分出新栏并返回 true；否则不处理。 */
export function dropConversationTabOnEdge(
  dragId: string,
  sourceGroupId: string,
  x: number,
  y: number,
): boolean {
  const target = edgeTargetAt(dragId, sourceGroupId, x, y);
  clearConversationTabEdge();
  if (!target) return false;
  const slaves = openSlavesIn(sourceGroupId, dragId);
  const layout = useChatSplitLayoutStore.getState();
  const previous = layout.tree;
  const groupIds = currentChatGroupIds();
  const newId = nextChatGroupId();
  const tree = splitChatLayout(
    reconcileChatLayout(previous, groupIds),
    target.groupId,
    newId,
    target.edge,
  );
  layout.setTree(tree);
  const moved = useChatStore
    .getState()
    .moveThreadToNewGroup(dragId, newId, insertIndexOf(tree, newId, groupIds));
  if (!moved) {
    layout.setTree(previous);
    return false;
  }
  carryOpenSlaves(newId, dragId, slaves);
  return true;
}
