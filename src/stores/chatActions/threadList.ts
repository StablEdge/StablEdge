import type { Thread } from "../../entities/chat/types";

/** 本地 thread 排序规则需与 Rust `thread_list` 保持一致。 */
export function sortThreadsForSidebar(threads: Thread[]): Thread[] {
  return [...threads].sort((a, b) => {
    const pinnedDelta = Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned));
    if (pinnedDelta !== 0) return pinnedDelta;
    return b.updatedAt - a.updatedAt;
  });
}

/**
 * 删除当前对话后改选哪一条（0090）：只在被删对话的同一组（同一项目 / 全局）里找，
 * 先找同组仍打开的相邻标签（先右后左，与关标签一致），再找侧栏里同组的相邻对话
 * （先下后上）；同组一条都没有就不选中，不跨组跳到别的项目或全局。
 */
export function pickActiveAfterDelete(
  state: {
    threads: readonly Thread[];
    openTabIds: readonly string[];
    activeThreadId: string | null;
  },
  deletedId: string,
): string | null {
  const { threads, openTabIds, activeThreadId } = state;
  if (activeThreadId !== deletedId) return activeThreadId;
  const deleted = threads.find((thread) => thread.id === deletedId);
  if (!deleted) return null;
  const groupOf = (thread: Thread) => thread.workspaceUuid ?? null;
  const group = threads.filter((thread) => groupOf(thread) === groupOf(deleted));
  const groupIds = new Set(group.map((thread) => thread.id));
  const tabs = openTabIds.filter((id) => groupIds.has(id));
  const tabIndex = tabs.indexOf(deletedId);
  const tabNeighbor =
    tabIndex >= 0 ? (tabs[tabIndex + 1] ?? tabs[tabIndex - 1]) : tabs[tabs.length - 1];
  if (tabNeighbor) return tabNeighbor;
  const index = group.findIndex((thread) => thread.id === deletedId);
  return group[index + 1]?.id ?? group[index - 1]?.id ?? null;
}
