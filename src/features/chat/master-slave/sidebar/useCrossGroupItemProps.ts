/**
 * 跨项目主从组里对话行的拖拽落点 / 「移动到分组」。
 *
 * 普通行的这几项来自所在项目抽屉（ProjectFolderTree）；跨项目组不挂在任何抽屉下，主、从对话
 * 又分属不同项目，这里按每条对话自己的项目，从同一份分组 store 取分组与归属，落点规则仍走
 * `resolveSidebarDrop`。新建分组要抽屉里的弹窗，组行拿不到，所以落到根层对话上不给落点。
 * 拖到别的项目的对话 / 主从组上 = 设为协作对话（`sidebarLinkDrop`）。
 */
import { useMemo } from "react";
import type { Thread } from "../../../../entities/chat/types";
import { useChatStore } from "../../../../stores/chatStore";
import { resolveSidebarDrop } from "../../sidebarFolders/sidebarDropTarget";
import { useSidebarFolderStore } from "../../sidebarFolders/sidebarFolderStore";
import type { MasterRowItemProps } from "./MasterThreadRow";
import { sidebarLinkDropHandlers } from "./sidebarLinkDrop";

export function useCrossGroupItemProps(): (thread: Thread) => MasterRowItemProps | undefined {
  const foldersByWorkspace = useSidebarFolderStore((s) => s.foldersByWorkspace);
  const folderIdByThread = useSidebarFolderStore((s) => s.folderIdByThread);
  const threads = useChatStore((s) => s.threads);

  return useMemo(() => {
    const threadById = new Map(threads.map((thread) => [thread.id, thread]));
    return (thread: Thread) => {
      const workspaceUuid = thread.workspaceUuid;
      if (!workspaceUuid) return undefined;
      const folders = foldersByWorkspace[workspaceUuid] ?? [];
      const ordered = [...folders.filter((f) => f.pinned), ...folders.filter((f) => !f.pinned)];
      // 与 ProjectFolderTree 一致：置顶对话与悬空归属都算根层。
      const folderIdOf = (threadId: string): string | null => {
        const target = threadById.get(threadId);
        if (!target || target.isPinned || target.workspaceUuid !== workspaceUuid) return null;
        const folderId = folderIdByThread[threadId];
        return folderId && folders.some((folder) => folder.id === folderId) ? folderId : null;
      };
      const moveThread = (threadId: string, folderId: string | null) => {
        void useSidebarFolderStore.getState().moveThread(workspaceUuid, threadId, folderId);
      };
      const { linkThread, canLinkTo } = sidebarLinkDropHandlers(workspaceUuid);
      return {
        moveTargets: ordered.map((folder) => ({ id: folder.id, name: folder.name })),
        currentFolderId: folderIdOf(thread.id),
        onMoveToFolder: moveThread,
        resolveDropTarget: (sourceThreadId: string, x: number, y: number) =>
          threadById.get(sourceThreadId)?.isPinned
            ? null
            : resolveSidebarDrop(x, y, {
                workspaceUuid,
                sourceThreadId,
                isProjectThread: (id) => folderIdOf(id) !== null,
                folderIdOf,
                moveThread,
                createFolderWith: () => undefined,
                linkThread,
                canLinkTo,
              }),
      };
    };
  }, [folderIdByThread, foldersByWorkspace, threads]);
}
