/**
 * 项目抽屉里的树：分组（一层）+ 根层未分组对话。
 *
 * 规则：
 * - 置顶分组排最前，同一段内按存储顺序（创建顺序；拖动分组标题行可整组换位，见 `useSidebarFolderSort`）。
 * - 置顶对话始终留在根层，不随分组隐藏；分组只收非置顶对话。
 * - 归属指向不存在 / 别的项目的分组时按未分组处理（懒兜底，不写回 store）。
 * - 删除分组只把对话退回根层，不删对话。
 * - 拖拽落点规则见 `sidebarDropTarget`；拖到别的项目的对话 / 主从组上 = 设为协作对话（`sidebarLinkDrop`）；新建 / 编辑统一走 `SidebarFolderModal`。
 * - 多选范围是整个项目（根层 + 各分组）：右键建组 / 批量拖拽只带非置顶的本项目对话。
 */
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Thread } from "../../../entities/chat/types";
import type { SidebarFolder } from "../../../features/chat/sidebarFolders/sidebarFolderStore";
import {
  resolveSidebarDrop,
  type SidebarThreadDropResolver,
} from "../../../features/chat/sidebarFolders/sidebarDropTarget";
import { useSidebarFolderSort } from "../../../features/chat/sidebarFolders/useSidebarFolderSort";
import { sidebarLinkDropHandlers } from "../../../features/chat/master-slave/sidebar/sidebarLinkDrop";
import {
  SidebarSelectionContext,
  type SidebarSelectionScope,
} from "../../../features/chat/sidebarSelection/sidebarSelectionContext";
import { SidebarFolderGroup } from "./SidebarFolderGroup";
import {
  SidebarThreadList,
  type SidebarFolderTarget,
  type SidebarThreadRowProps,
} from "./SidebarThreadList";

export function ProjectFolderTree({
  workspaceUuid,
  threads,
  folders,
  folderIdByThread,
  expandedFolders,
  onToggleFolder,
  onEditFolder,
  onTogglePinFolder,
  onDeleteFolder,
  onMoveThread,
  onDropThreadOnThread,
  onCreateFolderWith,
  rowProps,
  threadMeta,
}: {
  workspaceUuid: string;
  threads: Thread[];
  folders: SidebarFolder[];
  folderIdByThread: Record<string, string>;
  expandedFolders: Record<string, boolean>;
  onToggleFolder: (folderId: string) => void;
  onEditFolder: (folderId: string) => void;
  onTogglePinFolder: (folderId: string) => void;
  onDeleteFolder: (folderId: string) => void;
  onMoveThread: (threadId: string, folderId: string | null) => void;
  /** 两条根层对话拖到一起：交给上层弹窗确认是否新建分组。 */
  onDropThreadOnThread: (sourceId: string, targetId: string) => void;
  /** 右键「创建分组」/ 多选拖到根层对话上：弹窗新建分组，确认后把这些对话放进去。 */
  onCreateFolderWith: (threadIds: string[]) => void;
  rowProps: SidebarThreadRowProps;
  threadMeta?: (thread: Thread) => string | undefined;
}) {
  const { t } = useTranslation("workspace");
  const orderedFolders = useMemo(
    () => [...folders.filter((folder) => folder.pinned), ...folders.filter((f) => !f.pinned)],
    [folders],
  );
  const folderSort = useSidebarFolderSort(workspaceUuid, orderedFolders);
  const folderById = useMemo(
    () => new Map(folders.map((folder) => [folder.id, folder])),
    [folders],
  );
  const folderTargets: SidebarFolderTarget[] = useMemo(
    () => orderedFolders.map((folder) => ({ id: folder.id, name: folder.name })),
    [orderedFolders],
  );
  const threadById = useMemo(
    () => new Map(threads.map((thread) => [thread.id, thread])),
    [threads],
  );

  /** 渲染位置上的归属：置顶对话与悬空归属都算根层。 */
  const folderIdOf = useCallback(
    (threadId: string): string | null => {
      const thread = threadById.get(threadId);
      if (!thread || thread.isPinned) return null;
      const folderId = folderIdByThread[threadId];
      return folderId && folderById.has(folderId) ? folderId : null;
    },
    [folderById, folderIdByThread, threadById],
  );

  /** 能放进分组的：本项目、非置顶（置顶对话固定在根层，放进分组也看不到效果）。 */
  const groupable = useCallback(
    (ids: readonly string[]) =>
      ids.filter((id) => {
        const thread = threadById.get(id);
        return thread !== undefined && !thread.isPinned;
      }),
    [threadById],
  );

  const linkDrop = useMemo(() => sidebarLinkDropHandlers(workspaceUuid), [workspaceUuid]);

  const resolveDropTarget = useCallback<SidebarThreadDropResolver>(
    (draggedId, x, y, batch) => {
      const sources = groupable(batch ?? [draggedId]);
      if (sources.length === 0) return null;
      return resolveSidebarDrop(x, y, {
        workspaceUuid,
        sourceThreadId: sources.includes(draggedId) ? draggedId : sources[0],
        sourceThreadIds: sources,
        isProjectThread: (threadId) => threadById.has(threadId),
        folderIdOf,
        moveThread: onMoveThread,
        createFolderWith: onDropThreadOnThread,
        createFolderWithMany: onCreateFolderWith,
        linkThread: linkDrop.linkThread,
        canLinkTo: linkDrop.canLinkTo,
      });
    },
    [
      folderIdOf,
      groupable,
      linkDrop,
      onCreateFolderWith,
      onDropThreadOnThread,
      onMoveThread,
      threadById,
      workspaceUuid,
    ],
  );

  const selectionScope = useMemo<SidebarSelectionScope>(
    () => ({ scope: workspaceUuid, groupable, createFolderWith: onCreateFolderWith }),
    [groupable, onCreateFolderWith, workspaceUuid],
  );

  const rootThreads = threads.filter((thread) => folderIdOf(thread.id) === null);

  return (
    <SidebarSelectionContext.Provider value={selectionScope}>
      {orderedFolders.map((folder) => (
        <SidebarFolderGroup
          key={folder.id}
          workspaceUuid={workspaceUuid}
          folder={folder}
          threads={threads.filter((thread) => folderIdOf(thread.id) === folder.id)}
          expanded={expandedFolders[folder.id] === true}
          onToggle={() => onToggleFolder(folder.id)}
          rowProps={rowProps}
          moveTargets={folderTargets}
          onEdit={() => onEditFolder(folder.id)}
          onTogglePin={() => onTogglePinFolder(folder.id)}
          onDelete={() => onDeleteFolder(folder.id)}
          onMoveThread={onMoveThread}
          resolveDropTarget={resolveDropTarget}
          sort={folderSort(folder)}
        />
      ))}

      <SidebarThreadList
        threads={rootThreads}
        rowProps={rowProps}
        emptyText={t("sidebar.emptyThreads")}
        threadMeta={threadMeta}
        moveTargets={folderTargets}
        currentFolderId={null}
        onMoveThread={onMoveThread}
        resolveDropTarget={resolveDropTarget}
        className="space-y-0.5"
      />
    </SidebarSelectionContext.Provider>
  );
}
