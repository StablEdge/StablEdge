/**
 * 本机记住的「model_key → 显示名」（账号作用域持久化）。
 *
 * 模型下架后已不在目录里，回退顺序第 ② 步「同名模型」要拿它上一份目录里的显示名去匹配；
 * 应用重启后内存里的旧目录没了，所以单独记一份。每次目录刷新成功时合并写入，条数有上限。
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../platform/storage";
import { onScopedStorageChange, scopedPersistStorage } from "../platform/scopedStorage";

/** 最多记多少个模型的显示名；超出时丢最久没出现在目录里的。 */
export const MODEL_NAME_MEMORY_MAX_ENTRIES = 512;

interface ModelNameMemoryState {
  /** 插入顺序 = 最近一次出现在目录里的先后（旧的在前）。 */
  names: Record<string, string>;
  remember: (models: readonly { key: string; displayName: string }[]) => void;
}

/** 合并新目录的显示名：新出现 / 再次出现的移到末尾，超出上限从头部裁掉。 */
export function mergeModelNames(
  current: Record<string, string>,
  models: readonly { key: string; displayName: string }[],
  maxEntries: number = MODEL_NAME_MEMORY_MAX_ENTRIES,
): Record<string, string> {
  const seen = new Set(models.map((model) => model.key));
  const entries = Object.entries(current).filter(([key]) => !seen.has(key));
  for (const model of models) {
    if (model.key && model.displayName) entries.push([model.key, model.displayName]);
  }
  return Object.fromEntries(entries.slice(Math.max(0, entries.length - maxEntries)));
}

export const useModelNameMemoryStore = create<ModelNameMemoryState>()(
  persist(
    (set) => ({
      names: {},
      remember: (models) => {
        if (models.length === 0) return;
        set((state) => ({ names: mergeModelNames(state.names, models) }));
      },
    }),
    {
      name: PERSIST_KEY.MODEL_NAME_MEMORY_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({ names: state.names }),
    },
  ),
);

/** 记住的显示名；没有时为空串。 */
export function rememberedModelName(key: string): string {
  return useModelNameMemoryStore.getState().names[key] ?? "";
}

onScopedStorageChange(PERSIST_KEY.MODEL_NAME_MEMORY_V1, () => {
  void useModelNameMemoryStore.persist.rehydrate();
});
