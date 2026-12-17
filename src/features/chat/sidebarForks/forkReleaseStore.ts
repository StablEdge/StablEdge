/**
 * 被用户从原对话下「释放」出来的 fork（Q345）。只存本机前端（账号作用域），不改宿主的
 * `forked_from`：放回原对话下即删掉这条记录。
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../../../platform/storage";
import { onScopedStorageChange, scopedPersistStorage } from "../../../platform/scopedStorage";

interface LastRelease {
  threadId: string;
  /** 每次释放自增，提示条据此重新计时。 */
  seq: number;
}

interface ForkReleaseState {
  /** `{[fork id]: 释放时的原对话 id}`。 */
  released: Record<string, string>;
  /** 最近一次释放，供可撤销提示条用；不持久化。 */
  last: LastRelease | null;
  release: (threadId: string, parentThreadId: string) => void;
  restore: (threadId: string) => void;
  /** 撤销最近一次释放。 */
  undo: () => void;
  dismiss: () => void;
  /** 对话删除后清掉它的记录。 */
  forget: (threadId: string) => void;
}

function without(record: Record<string, string>, threadId: string): Record<string, string> {
  if (record[threadId] === undefined) return record;
  const next = { ...record };
  delete next[threadId];
  return next;
}

export const useForkReleaseStore = create<ForkReleaseState>()(
  persist(
    (set, get) => ({
      released: {},
      last: null,
      release: (threadId, parentThreadId) =>
        set((state) => ({
          released: { ...state.released, [threadId]: parentThreadId },
          last: { threadId, seq: (state.last?.seq ?? 0) + 1 },
        })),
      restore: (threadId) =>
        set((state) => ({
          released: without(state.released, threadId),
          last: state.last?.threadId === threadId ? null : state.last,
        })),
      undo: () => {
        const last = get().last;
        if (last) get().restore(last.threadId);
      },
      dismiss: () => set({ last: null }),
      forget: (threadId) => get().restore(threadId),
    }),
    {
      name: PERSIST_KEY.SIDEBAR_FORK_RELEASED_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({ released: state.released }),
    },
  ),
);

// 多窗口共用一份：别的窗口释放 / 放回后重读，避免下一次写入覆盖对方。
onScopedStorageChange(PERSIST_KEY.SIDEBAR_FORK_RELEASED_V1, () => {
  void useForkReleaseStore.persist.rehydrate();
});
