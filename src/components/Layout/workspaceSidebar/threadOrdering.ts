import type { Thread } from "../../../entities/chat/types";
import { SIDEBAR_PINNED_THREAD_LIMIT } from "./constants";

function sortByLatestUpdated(a: Thread, b: Thread): number {
  return b.updatedAt - a.updatedAt;
}

/** 抽屉内的对话顺序：置顶（最多 `SIDEBAR_PINNED_THREAD_LIMIT` 条）在前，其余按最近更新。 */
export function orderedPagedThreads(threads: Thread[]): Thread[] {
  const pinned = threads
    .filter((thread) => thread.isPinned)
    .sort(sortByLatestUpdated)
    .slice(0, SIDEBAR_PINNED_THREAD_LIMIT);
  const pinnedIds = new Set(pinned.map((thread) => thread.id));
  const regular = threads.filter((thread) => !pinnedIds.has(thread.id)).sort(sortByLatestUpdated);
  return [...pinned, ...regular];
}
