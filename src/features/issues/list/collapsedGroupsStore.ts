/**
 * 统一列表各组的收起状态（v3 第二节「组可收起」），按账号作用域持久化，重启后保持。
 * 只存收起的组 key；不在列表里的组默认展开。
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../../../platform/storage";
import { onScopedStorageChange, scopedPersistStorage } from "../../../platform/scopedStorage";
import { ISSUE_LIST_GROUPS, type IssueListGroupKey } from "./constants";

interface IssueListCollapsedState {
  collapsed: IssueListGroupKey[];
  toggle: (key: IssueListGroupKey) => void;
}

/** 读回来的值可能来自旧版本或被手改：只留认识的组 key。 */
function knownGroups(value: unknown): IssueListGroupKey[] {
  if (!Array.isArray(value)) return [];
  return ISSUE_LIST_GROUPS.filter((key) => value.includes(key));
}

export const useIssueListCollapsedStore = create<IssueListCollapsedState>()(
  persist(
    (set) => ({
      collapsed: [],
      toggle: (key) =>
        set((state) => ({
          collapsed: state.collapsed.includes(key)
            ? state.collapsed.filter((item) => item !== key)
            : [...state.collapsed, key],
        })),
    }),
    {
      name: PERSIST_KEY.ISSUE_LIST_COLLAPSED_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({ collapsed: state.collapsed }),
      merge: (persisted, current) => ({
        ...current,
        collapsed: knownGroups((persisted as { collapsed?: unknown } | undefined)?.collapsed),
      }),
    },
  ),
);

// 多窗口共用一份：别的窗口收起 / 展开后重读，避免下一次写入覆盖对方。
onScopedStorageChange(PERSIST_KEY.ISSUE_LIST_COLLAPSED_V1, () => {
  void useIssueListCollapsedStore.persist.rehydrate();
});
