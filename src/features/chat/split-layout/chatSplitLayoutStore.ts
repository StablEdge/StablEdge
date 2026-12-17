/**
 * 对话分栏布局树与拖动中的落点（哪一栏、哪条边）。树随标签快照一起持久化
 * （`registerTabsLayoutExtras`），写入前按当前 `chatGroups` 对齐。
 */
import { create } from "zustand";
import { useChatStore } from "../../../stores/chatStore";
import {
  registerTabsLayoutExtras,
  writeConversationTabs,
} from "../../../stores/chatTabsPersistence";
import type { WorkspaceDropEdge, WorkspaceNode } from "../../../stores/workspaceLayoutTree";
import { parseChatLayout, reconcileChatLayout } from "./chatSplitTree";

export interface ChatPaneDropTarget {
  groupId: string;
  edge: WorkspaceDropEdge;
}

interface ChatSplitLayoutState {
  /** null = 还没有分过上下（按 `chatGroups` 顺序左右等分）。 */
  tree: WorkspaceNode | null;
  dropTarget: ChatPaneDropTarget | null;
  setTree: (tree: WorkspaceNode | null) => void;
  setDropTarget: (target: ChatPaneDropTarget | null) => void;
}

export const useChatSplitLayoutStore = create<ChatSplitLayoutState>()((set, get) => ({
  tree: null,
  dropTarget: null,
  setTree: (tree) => set({ tree }),
  setDropTarget: (target) => {
    const current = get().dropTarget;
    if (current?.groupId === target?.groupId && current?.edge === target?.edge) return;
    set({ dropTarget: target });
  },
}));

export function currentChatGroupIds(): string[] {
  return useChatStore.getState().chatGroups.map((group) => group.id);
}

/** 本栏是不是当前落点，是则给出哪条边。 */
export function useChatPaneDropEdge(groupId: string): WorkspaceDropEdge | null {
  return useChatSplitLayoutStore((s) =>
    s.dropTarget?.groupId === groupId ? s.dropTarget.edge : null,
  );
}

registerTabsLayoutExtras({
  capture: () => {
    const { tree } = useChatSplitLayoutStore.getState();
    return tree ? reconcileChatLayout(tree, currentChatGroupIds()) : null;
  },
  hydrate: (layout) => useChatSplitLayoutStore.getState().setTree(parseChatLayout(layout)),
});

useChatSplitLayoutStore.subscribe((state, previous) => {
  if (state.tree !== previous.tree) writeConversationTabs(useChatStore.getState());
});
