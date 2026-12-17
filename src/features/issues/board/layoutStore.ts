/**
 * 待办任务页的显示方式（看板 / 列表），按账号作用域持久化，重启后保持。
 * null 表示这个账号还没选过：页面先给出选择卡片，选完才记住。
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../../../platform/storage";
import { onScopedStorageChange, scopedPersistStorage } from "../../../platform/scopedStorage";

export type IssuesLayout = "board" | "list";

export const ISSUES_LAYOUTS: readonly IssuesLayout[] = ["board", "list"];

interface IssuesLayoutState {
  layout: IssuesLayout | null;
  setLayout: (layout: IssuesLayout) => void;
}

/** 读回来的值可能来自旧版本或被手改：只认识两种显示方式，其余当作没选过。 */
export function knownLayout(value: unknown): IssuesLayout | null {
  return ISSUES_LAYOUTS.find((layout) => layout === value) ?? null;
}

export const useIssuesLayoutStore = create<IssuesLayoutState>()(
  persist(
    (set) => ({
      layout: null,
      setLayout: (layout) => set({ layout }),
    }),
    {
      name: PERSIST_KEY.ISSUES_LAYOUT_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({ layout: state.layout }),
      merge: (persisted, current) => ({
        ...current,
        layout: knownLayout((persisted as { layout?: unknown } | undefined)?.layout),
      }),
    },
  ),
);

// 多窗口共用一份：别的窗口切换后重读，两边显示方式保持一致。
onScopedStorageChange(PERSIST_KEY.ISSUES_LAYOUT_V1, () => {
  void useIssuesLayoutStore.persist.rehydrate();
});
