/**
 * 项目抽屉的分组接线：分组列表、归属、新建 / 编辑 / 删除 / 移动。
 *
 * 新建与编辑统一走 `SidebarFolderModal`；拖拽「对话 A → 对话 B」只是用两条对话
 * 预填这个表单，仍然由用户在模态窗里确认名称、图标和颜色。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Thread } from "../../../entities/chat/types";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import {
  DEFAULT_SIDEBAR_FOLDER_COLOR,
  DEFAULT_SIDEBAR_FOLDER_ICON,
  type SidebarFolderColorKey,
  type SidebarFolderIconKey,
} from "./sidebarFolderAppearance";
import type { SidebarFolder } from "./sidebarFolderStore";
import { useSidebarFolderStore } from "./sidebarFolderStore";

const EMPTY_FOLDERS: SidebarFolder[] = [];

export interface SidebarFolderEditorState {
  /** `null` 表示新建；否则是正在编辑的分组 id。 */
  folderId: string | null;
  /** 拖拽创建的种子对话：确认后移进新分组。 */
  seedThreadIds: string[];
  seedLabels: string[];
  name: string;
  icon: SidebarFolderIconKey;
  color: SidebarFolderColorKey;
}

export function useSidebarFolders(workspaceUuid: string | undefined, threads: Thread[]) {
  const folders = useSidebarFolderStore((s) =>
    workspaceUuid ? (s.foldersByWorkspace[workspaceUuid] ?? EMPTY_FOLDERS) : EMPTY_FOLDERS,
  );
  const folderIdByThread = useSidebarFolderStore((s) => s.folderIdByThread);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [editor, setEditor] = useState<SidebarFolderEditorState | null>(null);
  // actions 要稳定（列表行是 memo 的），编辑态走 ref 给 saveEditor 读。
  const editorRef = useRef<SidebarFolderEditorState | null>(editor);
  editorRef.current = editor;
  const threadsRef = useRef(threads);
  threadsRef.current = threads;

  // 分组镜像第一次用到时从宿主拉（拉过直接返回）。悬空归属由宿主在写入时清，前端不再懒清。
  useEffect(() => {
    if (!workspaceUuid) return;
    void useSidebarFolderStore.getState().ensureLoaded();
  }, [workspaceUuid]);

  const actions = useMemo(() => {
    const openCreateWith = (threadIds: string[]) => {
      const titleOf = (id: string) => {
        const thread = threadsRef.current.find((item) => item.id === id);
        return thread ? resolveThreadDisplayTitle(thread.title) : id;
      };
      setEditor({
        folderId: null,
        seedThreadIds: threadIds,
        seedLabels: threadIds.map(titleOf),
        name: "",
        icon: DEFAULT_SIDEBAR_FOLDER_ICON,
        color: DEFAULT_SIDEBAR_FOLDER_COLOR,
      });
    };
    return {
      openCreate: (seedThreadIds: string[] = [], seedLabels: string[] = []) =>
        setEditor({
          folderId: null,
          seedThreadIds,
          seedLabels,
          name: "",
          icon: DEFAULT_SIDEBAR_FOLDER_ICON,
          color: DEFAULT_SIDEBAR_FOLDER_COLOR,
        }),
      /** 两条根层对话拖到一起：弹窗确认新建分组，确认后两条一起放进去。 */
      openCreateFromDrop: (sourceId: string, targetId: string) =>
        openCreateWith([sourceId, targetId]),
      /** 右键「创建分组」/ 多选拖到根层对话上：弹窗确认，确认后这些对话一起放进去。 */
      openCreateWith,
      openEdit: (folderId: string) => {
        if (!workspaceUuid) return;
        const folder = useSidebarFolderStore
          .getState()
          .foldersByWorkspace[workspaceUuid]?.find((item) => item.id === folderId);
        if (!folder) return;
        setEditor({
          folderId,
          seedThreadIds: [],
          seedLabels: [],
          name: folder.name,
          icon: folder.icon,
          color: folder.color,
        });
      },
      closeEditor: () => setEditor(null),
      saveEditor: (name: string, icon: SidebarFolderIconKey, color: SidebarFolderColorKey) => {
        const current = editorRef.current;
        if (!workspaceUuid || !current) return;
        const store = useSidebarFolderStore.getState();
        setEditor(null);
        if (current.folderId) {
          void store.updateFolder(workspaceUuid, current.folderId, { name, icon, color });
          return;
        }
        // 新分组的 id 由宿主发：等建好再把种子对话放进去；失败时 store 已给过提示。
        void store.createFolder(workspaceUuid, name, { icon, color }).then((folderId) => {
          if (!folderId) return;
          for (const threadId of current.seedThreadIds) {
            void store.moveThread(workspaceUuid, threadId, folderId);
          }
          setExpandedFolders((prev) => ({ ...prev, [folderId]: true }));
        });
      },
      remove: (folderId: string) => {
        if (!workspaceUuid) return;
        void useSidebarFolderStore.getState().deleteFolder(workspaceUuid, folderId);
        setEditor((current) => (current?.folderId === folderId ? null : current));
      },
      move: (threadId: string, folderId: string | null) => {
        if (!workspaceUuid) return;
        void useSidebarFolderStore.getState().moveThread(workspaceUuid, threadId, folderId);
        // 移进去后立刻展开目标组，否则看起来像没反应。
        if (folderId) setExpandedFolders((prev) => ({ ...prev, [folderId]: true }));
      },
      togglePin: (folderId: string) => {
        if (!workspaceUuid) return;
        void useSidebarFolderStore.getState().togglePinFolder(workspaceUuid, folderId);
      },
      toggle: (folderId: string) =>
        setExpandedFolders((prev) => ({ ...prev, [folderId]: !prev[folderId] })),
    };
  }, [workspaceUuid]);

  return { folders, folderIdByThread, expandedFolders, editor, actions };
}
