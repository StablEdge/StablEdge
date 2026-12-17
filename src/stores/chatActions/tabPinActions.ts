/**
 * 对话标签前置：前置 / 取消前置，以及带前置边界钳制的拖动重排。
 * 前置标志按对话 id 记在 `pinnedTabIds`，随对话标签快照一起落盘。
 */
import type { ChatState } from "../chatState";
import type { ChatGet, ChatSet } from "./actionTypes";
import { canTogglePin, clampPinnedReorder, pinPredicate, placeAtPinBoundary } from "./tabPinOrder";

export type TabPinActionsSlice = Pick<ChatState, "togglePinTab" | "reorderTab">;

export function createTabPinActions(set: ChatSet, get: ChatGet): TabPinActionsSlice {
  return {
    togglePinTab: (groupId, id) => {
      get().focusChatGroup(groupId);
      const state = get();
      if (!state.openTabIds.includes(id) || !canTogglePin(id, state.openTabIds)) return;
      const pinnedTabIds = state.pinnedTabIds.includes(id)
        ? state.pinnedTabIds.filter((item) => item !== id)
        : [...state.pinnedTabIds, id];
      const isPinned = pinPredicate(pinnedTabIds, state.openTabIds);
      set({ pinnedTabIds, openTabIds: placeAtPinBoundary(state.openTabIds, isPinned, id) });
    },

    reorderTab: (draggedId, targetId, placement) =>
      set((s) => ({
        openTabIds: clampPinnedReorder(
          s.openTabIds,
          pinPredicate(s.pinnedTabIds, s.openTabIds),
          draggedId,
          targetId,
          placement,
        ),
      })),
  };
}

/** 用户关闭标签时去掉它的前置标志（收起、拆栏挪走不算关闭，标志保留）。 */
export function withoutPin(pinnedTabIds: string[], id: string): string[] {
  return pinnedTabIds.includes(id) ? pinnedTabIds.filter((item) => item !== id) : pinnedTabIds;
}
