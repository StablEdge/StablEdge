/**
 * 左栏联调组「小眼睛」：按组 uuid 记住是否显示成员项目，按账号作用域持久化，多窗口共用一份。
 * 只存睁开的组；不在列表里的组默认闭眼（成员收起）。
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../../../platform/storage";
import { onScopedStorageChange, scopedPersistStorage } from "../../../platform/scopedStorage";

interface CompositeMembersShownState {
  /** 睁开（显示成员）的联调组 uuid。 */
  shown: string[];
  toggle: (workspaceUuid: string) => void;
  /** 只保留仍存在的组；传空集合视为项目列表还没加载，不清理。 */
  prune: (existingUuids: ReadonlySet<string>) => void;
}

/** 读回来的值可能来自旧版本或被手改：只留非空字符串，并去重。 */
function validUuids(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const kept = value.filter((item): item is string => typeof item === "string" && item !== "");
  return [...new Set(kept)];
}

export const useCompositeMembersShownStore = create<CompositeMembersShownState>()(
  persist(
    (set) => ({
      shown: [],
      toggle: (workspaceUuid) =>
        set((state) => ({
          shown: state.shown.includes(workspaceUuid)
            ? state.shown.filter((uuid) => uuid !== workspaceUuid)
            : [...state.shown, workspaceUuid],
        })),
      prune: (existingUuids) =>
        set((state) => {
          if (existingUuids.size === 0) return state;
          const kept = state.shown.filter((uuid) => existingUuids.has(uuid));
          return kept.length === state.shown.length ? state : { shown: kept };
        }),
    }),
    {
      name: PERSIST_KEY.SIDEBAR_COMPOSITE_MEMBERS_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({ shown: state.shown }),
      merge: (persisted, current) => ({
        ...current,
        shown: validUuids((persisted as { shown?: unknown } | undefined)?.shown),
      }),
    },
  ),
);

/** 该联调组当前是否睁眼（显示成员项目）。 */
export function useCompositeMembersShown(workspaceUuid: string | undefined): boolean {
  return useCompositeMembersShownStore((s) =>
    workspaceUuid ? s.shown.includes(workspaceUuid) : false,
  );
}

// 多窗口共用一份：别的窗口切换后重读，避免下一次写入覆盖对方。
onScopedStorageChange(PERSIST_KEY.SIDEBAR_COMPOSITE_MEMBERS_V1, () => {
  void useCompositeMembersShownStore.persist.rehydrate();
});
