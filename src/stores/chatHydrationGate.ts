import { currentAccountScopeGeneration } from "../platform/accountScope";

/**
 * 全量保存的 fail-closed 门禁。
 *
 * 该模块不依赖 Zustand，避免 persistence → store 的循环依赖。状态仍由 thread
 * actions 与 `hydratedRevisionByThread` 同步维护；分页加载和页面淘汰不得授权。
 */
const hydratedThreads = new Map<string, number | null>();
/**
 * 全量段已释放、只剩库里副本的子代理线程。之后再到的 worker 帧（续聊、后台回放）得先把库里
 * 的历史读回来并入，才能放行保存；否则保存会用这几帧覆盖整条历史。
 */
const releasedThreads = new Set<string>();

function key(threadId: string, generation = currentAccountScopeGeneration()): string {
  return `${generation}:${threadId}`;
}

export function markThreadHydrated(
  threadId: string,
  revision: number | null = null,
  generation = currentAccountScopeGeneration(),
): void {
  hydratedThreads.set(key(threadId, generation), revision);
  releasedThreads.delete(key(threadId, generation));
}

export function markThreadReleased(
  threadId: string,
  generation = currentAccountScopeGeneration(),
): void {
  releasedThreads.add(key(threadId, generation));
}

/** 线程是否处于「已释放」状态；是则清掉标记并返回 true，调用方负责从库里读回历史。 */
export function takeThreadReleased(threadId: string): boolean {
  return releasedThreads.delete(key(threadId));
}

export function revokeThreadHydration(
  threadId: string,
  generation = currentAccountScopeGeneration(),
): void {
  hydratedThreads.delete(key(threadId, generation));
}

export function resetThreadHydration(): void {
  hydratedThreads.clear();
  releasedThreads.clear();
}

export function isThreadHydrated(threadId: string): boolean {
  return hydratedThreads.has(key(threadId));
}

export function getThreadHydratedRevision(threadId: string): number | null | undefined {
  return hydratedThreads.get(key(threadId));
}

export function updateThreadHydratedRevision(threadId: string, revision: number): void {
  const scopedKey = key(threadId);
  if (hydratedThreads.has(scopedKey)) hydratedThreads.set(scopedKey, revision);
}
