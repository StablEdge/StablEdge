import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../../../platform/storage";
import { onScopedStorageChange, scopedPersistStorage } from "../../../platform/scopedStorage";

/** 只记最近收起的这么多条，避免持久化无限增长；更早的就是普通的已关闭对话。 */
export const MAX_FOLDED_TABS = 200;

interface TabFoldState {
  /** 已收起的对话 id，按收起先后（最近的在后）。 */
  foldedIds: string[];
  add: (ids: readonly string[]) => void;
  remove: (ids: readonly string[]) => void;
}

/**
 * 对话标签的收纳：收起只是把标签移出标签栏、记进这里，不关闭也不删除对话。
 * 按账号落到本地持久化，重启后收纳里的对话还在。
 */
export const useTabFoldStore = create<TabFoldState>()(
  persist(
    (set) => ({
      foldedIds: [],
      add: (ids) =>
        set((state) => {
          const adding = new Set(ids);
          const next = [...state.foldedIds.filter((id) => !adding.has(id)), ...adding];
          return { foldedIds: next.slice(-MAX_FOLDED_TABS) };
        }),
      remove: (ids) =>
        set((state) => {
          const removing = new Set(ids);
          if (!state.foldedIds.some((id) => removing.has(id))) return state;
          return { foldedIds: state.foldedIds.filter((id) => !removing.has(id)) };
        }),
    }),
    {
      name: PERSIST_KEY.CONVERSATION_TAB_FOLD_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({ foldedIds: state.foldedIds }),
    },
  ),
);

// 多个窗口共用一份：别的窗口收起 / 恢复后重读，免得下一次写入把对方的改动盖回去。
onScopedStorageChange(PERSIST_KEY.CONVERSATION_TAB_FOLD_V1, () => {
  void useTabFoldStore.persist.rehydrate();
});
