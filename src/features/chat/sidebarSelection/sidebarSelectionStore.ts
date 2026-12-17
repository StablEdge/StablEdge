/**
 * 侧栏对话多选：选区本身用通用的 `createSelectionStore`（src/shared/ui/selection），
 * 这里只多一份「等待确认的批量删除」，确认框由 `SidebarSelectionHost` 统一渲染。
 *
 * 选区范围：项目抽屉按项目 uuid，其余抽屉按抽屉实例；在别的范围里 Ctrl+点击会重新开始选区，
 * 避免批量建组时把别的项目的对话也带进去。
 */
import { create } from "zustand";
import { batchIdsFor as batchOf, createSelectionStore } from "../../../shared/ui/selection";

export const useSidebarSelectionStore = createSelectionStore();

interface SidebarBatchDeleteState {
  /** 等待确认的批量删除；`null` 表示确认框未打开。 */
  pendingIds: string[] | null;
  request: (ids: string[]) => void;
  close: () => void;
}

export const useSidebarBatchDeleteStore = create<SidebarBatchDeleteState>((set) => ({
  pendingIds: null,
  request: (ids) => set({ pendingIds: ids.length > 0 ? ids : null }),
  close: () => set({ pendingIds: null }),
}));

/** 当前选区里含 `threadId` 且不止一条时，返回整个选区；否则只返回它自己。 */
export function batchIdsFor(threadId: string): string[] {
  return batchOf(useSidebarSelectionStore.getState(), threadId);
}
