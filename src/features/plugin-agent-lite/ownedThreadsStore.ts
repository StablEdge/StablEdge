/**
 * 「本插件建的对话」登记（契约 §3.1 `thread.kind="new"`、§3.3）。
 *
 * - 插件经 `agent.lite.send` 新建的对话记在这里：thread id → 建它的插件；`threads.list` /
 *   `threads.get` 只认这张表。用户自己建的对话、插件经 `current` / `id` 发进去的对话都不在表里。
 * - 按账号作用域持久化，多窗口共用一份（别的窗口写了就重读）；对话被删后由
 *   {@link OwnedThreadsState.prune} 按现存对话清掉，不会无界增长。
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../../platform/storage";
import { onScopedStorageChange, scopedPersistStorage } from "../../platform/scopedStorage";
import { PLUGIN_AGENT_LITE_THREADS_PERSIST_VERSION } from "./constants";

export interface OwnedThread {
  pluginId: string;
  createdAt: number;
}

export type OwnedThreadMap = Readonly<Record<string, OwnedThread>>;

interface OwnedThreadsState {
  threads: OwnedThreadMap;
  register: (threadId: string, pluginId: string, createdAt: number) => void;
  /** 只留 `existingThreadIds` 里还在的对话。 */
  prune: (existingThreadIds: readonly string[]) => void;
}

/** 读回来的值可能被手改或来自别的版本：只留形状正确的条目。 */
export function sanitizeOwnedThreads(value: unknown): Record<string, OwnedThread> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, OwnedThread> = {};
  for (const [threadId, entry] of Object.entries(value)) {
    if (!threadId || !entry || typeof entry !== "object") continue;
    const record: Record<string, unknown> = { ...entry };
    const { pluginId, createdAt } = record;
    if (typeof pluginId !== "string" || !pluginId) continue;
    if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) continue;
    out[threadId] = { pluginId, createdAt };
  }
  return out;
}

export function pruneOwnedThreads(
  current: OwnedThreadMap,
  existingThreadIds: readonly string[],
): OwnedThreadMap {
  const existing = new Set(existingThreadIds);
  const kept = Object.entries(current).filter(([threadId]) => existing.has(threadId));
  return kept.length === Object.keys(current).length ? current : Object.fromEntries(kept);
}

export const useOwnedThreadsStore = create<OwnedThreadsState>()(
  persist(
    (set) => ({
      threads: {},
      register: (threadId, pluginId, createdAt) =>
        set((state) => ({ threads: { ...state.threads, [threadId]: { pluginId, createdAt } } })),
      prune: (existingThreadIds) =>
        set((state) => ({ threads: pruneOwnedThreads(state.threads, existingThreadIds) })),
    }),
    {
      name: PERSIST_KEY.PLUGIN_AGENT_LITE_THREADS_V1,
      version: PLUGIN_AGENT_LITE_THREADS_PERSIST_VERSION,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({ threads: state.threads }),
      merge: (persisted, current) => {
        const snapshot: unknown = persisted;
        const threads =
          snapshot && typeof snapshot === "object" && "threads" in snapshot
            ? snapshot.threads
            : undefined;
        return { ...current, threads: sanitizeOwnedThreads(threads) };
      },
    },
  ),
);

/** 这个插件建的、仍登记着的对话 id。 */
export function ownedThreadIds(pluginId: string): string[] {
  const { threads } = useOwnedThreadsStore.getState();
  return Object.keys(threads).filter((threadId) => threads[threadId]?.pluginId === pluginId);
}

export function isThreadOwnedBy(threadId: string, pluginId: string): boolean {
  return useOwnedThreadsStore.getState().threads[threadId]?.pluginId === pluginId;
}

// 多窗口共用一份：一个窗口里插件建了对话，别的窗口的插件也能列出来。
onScopedStorageChange(PERSIST_KEY.PLUGIN_AGENT_LITE_THREADS_V1, () => {
  void useOwnedThreadsStore.persist.rehydrate();
});
