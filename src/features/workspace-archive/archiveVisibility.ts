/**
 * 侧栏里哪些项目、对话因归档而不显示（数据层契约 §1：命令照常返回已归档的，前端过滤）。
 *
 * - 已归档项目不显示；它名下的对话跟着项目一起收起（归档项目不写 thread.archived_at）。
 * - 已归档对话不显示，但能被搜索到。
 * - 暂留（设计稿 §3.1）：当前对话所在的已归档项目照常显示（变淡、标「已归档，切走后隐藏」），
 *   当前对话本身是已归档对话时也照常显示。所以「刚归档的当前项目」和「从搜索 / 通知打开的已归档对话」
 *   是同一条规则：切到别处后自然隐藏，不需要另存暂留状态。
 */
import { useMemo } from "react";
import type { WorkspaceInfo } from "../../generated/commands";
import { isWorkspaceArchived } from "../../entities/workspace/visibleWorkspaces";

/** 项目是否已归档只有一份实现：`entities/workspace/visibleWorkspaces`。 */
type ArchivableWorkspace = Pick<WorkspaceInfo, "uuid" | "archived_at">;

interface ArchivableThread {
  id: string;
  workspaceUuid?: string | null;
  archivedAt?: number | null;
}

export function isThreadArchived(thread: ArchivableThread): boolean {
  return thread.archivedAt != null;
}

export interface SidebarArchiveView<W, T> {
  /** 侧栏要显示的项目（未归档的 + 暂留的那一个）。 */
  workspaces: W[];
  /** 侧栏要显示的对话。 */
  threads: T[];
  /** 暂留的已归档当前项目；没有时为 null。 */
  keptWorkspaceUuid: string | null;
  /** 「已归档 N 个项目 ›」里的 N，不含暂留的那个。 */
  archivedProjectCount: number;
}

export function sidebarArchiveView<W extends ArchivableWorkspace, T extends ArchivableThread>(
  workspaces: readonly W[],
  threads: readonly T[],
  activeThreadId: string | null,
): SidebarArchiveView<W, T> {
  const archivedUuids = new Set(workspaces.filter(isWorkspaceArchived).map((ws) => ws.uuid));
  const hasArchivedThread = threads.some(isThreadArchived);
  if (archivedUuids.size === 0 && !hasArchivedThread) {
    return {
      workspaces: workspaces as W[],
      threads: threads as T[],
      keptWorkspaceUuid: null,
      archivedProjectCount: 0,
    };
  }
  const active = activeThreadId
    ? threads.find((thread) => thread.id === activeThreadId)
    : undefined;
  const activeUuid = active?.workspaceUuid ?? null;
  const keptWorkspaceUuid = activeUuid && archivedUuids.has(activeUuid) ? activeUuid : null;
  const hiddenUuid = (uuid: string | null | undefined) =>
    uuid != null && uuid !== keptWorkspaceUuid && archivedUuids.has(uuid);
  return {
    workspaces: workspaces.filter((ws) => !hiddenUuid(ws.uuid)),
    threads: threads.filter(
      (thread) =>
        thread.id === activeThreadId ||
        (!isThreadArchived(thread) && !hiddenUuid(thread.workspaceUuid)),
    ),
    keptWorkspaceUuid,
    archivedProjectCount: archivedUuids.size - (keptWorkspaceUuid ? 1 : 0),
  };
}

/** `sidebarArchiveView` 的记忆化版本；没有任何归档时原样返回入参数组，下游 memo 不失效。 */
export function useSidebarArchiveView<W extends ArchivableWorkspace, T extends ArchivableThread>(
  workspaces: readonly W[] | undefined,
  threads: readonly T[],
  activeThreadId: string | null,
): SidebarArchiveView<W, T> {
  return useMemo(
    () => sidebarArchiveView(workspaces ?? [], threads, activeThreadId),
    [workspaces, threads, activeThreadId],
  );
}
