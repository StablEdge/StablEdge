import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../../../../platform/storage";
import { onScopedStorageChange, scopedPersistStorage } from "../../../../platform/scopedStorage";

/** 左栏里一组主从的展开记录：`group` 是跨项目组行，`master` 是主对话行。 */
export interface MasterExpandRecord {
  group?: boolean;
  master?: boolean;
}
export type MasterExpandPart = keyof MasterExpandRecord;

interface SidebarMasterExpandState {
  records: Record<string, MasterExpandRecord>;
  set: (masterId: string, part: MasterExpandPart, expanded: boolean) => void;
  /** 只保留仍是主对话的记录（解除全部、删除对话后由宿主事件触发）。 */
  prune: (masterIds: ReadonlySet<string>) => void;
}

/** 没有记录时：有从对话报错就展开，否则收起。 */
export function isMasterExpanded(
  record: MasterExpandRecord | undefined,
  part: MasterExpandPart,
  hasError: boolean,
): boolean {
  return record?.[part] ?? hasError;
}

export const useSidebarMasterExpandStore = create<SidebarMasterExpandState>()(
  persist(
    (set) => ({
      records: {},
      set: (masterId, part, expanded) =>
        set((state) => ({
          records: {
            ...state.records,
            [masterId]: { ...state.records[masterId], [part]: expanded },
          },
        })),
      prune: (masterIds) =>
        set((state) => {
          const kept = Object.entries(state.records).filter(([id]) => masterIds.has(id));
          if (kept.length === Object.keys(state.records).length) return state;
          return { records: Object.fromEntries(kept) };
        }),
    }),
    {
      name: PERSIST_KEY.SIDEBAR_MASTER_EXPAND_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({ records: state.records }),
    },
  ),
);

// 多窗口共用一份：别的窗口改了展开状态后重读，避免下一次写入覆盖对方。
onScopedStorageChange(PERSIST_KEY.SIDEBAR_MASTER_EXPAND_V1, () => {
  void useSidebarMasterExpandStore.persist.rehydrate();
});
