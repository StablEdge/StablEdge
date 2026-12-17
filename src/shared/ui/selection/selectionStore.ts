/**
 * 通用多选状态（Ctrl / ⌘ + 点击切换、普通点击清空、按 id 列表批量操作）。
 *
 * - 每个使用方用 `createSelectionStore()` 建自己的一份，互不串选。
 * - 选区只在一个「范围」（scope）内成立：在别的范围里切换会以那一项重新开始，
 *   避免一次批量操作跨越不该混在一起的列表（如不同项目）。
 * - 不持久化；使用方在列表卸载时自行 `clear()`（`useSelectionClearTriggers` 会做）。
 */
import { create, type StoreApi, type UseBoundStore } from "zustand";

export interface SelectionState {
  /** 选区所在范围；没有选区时为 `null`。 */
  scope: string | null;
  /** 已选 id，按选中先后。 */
  ids: string[];
  /** 切换一项；范围不同则以这一项重新开始。 */
  toggle: (id: string, scope: string) => void;
  /** 直接换成给定的选区（如批量操作部分失败时只留失败项）。 */
  replace: (ids: string[], scope: string | null) => void;
  clear: () => void;
}

export type SelectionStore = UseBoundStore<StoreApi<SelectionState>>;

export function createSelectionStore(): SelectionStore {
  return create<SelectionState>((set) => ({
    scope: null,
    ids: [],
    toggle: (id, scope) =>
      set((state) => {
        if (state.scope !== scope) return { scope, ids: [id] };
        const ids = state.ids.includes(id)
          ? state.ids.filter((item) => item !== id)
          : [...state.ids, id];
        return { scope: ids.length > 0 ? scope : null, ids };
      }),
    replace: (ids, scope) => set({ ids, scope: ids.length > 0 ? scope : null }),
    clear: () => set((state) => (state.ids.length === 0 ? state : { scope: null, ids: [] })),
  }));
}

/** 多选里含 `id` 且不止一项时返回整个选区（批量操作对象），否则只返回它自己。 */
export function batchIdsFor(state: Pick<SelectionState, "ids">, id: string): string[] {
  return state.ids.length > 1 && state.ids.includes(id) ? state.ids : [id];
}

/** 是否是「切换选中」的点击：Ctrl（Windows / Linux）或 ⌘（macOS）。 */
export function isSelectionToggleClick(e: { ctrlKey: boolean; metaKey: boolean }): boolean {
  return e.ctrlKey || e.metaKey;
}
