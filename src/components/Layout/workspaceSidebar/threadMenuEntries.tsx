/**
 * 侧栏对话行的右键菜单项（从 `SidebarThreadItem` 抽出）：置顶、重命名、移动到子抽屉、
 * 引用到新对话、在新窗口中打开 / 切换到所在窗口、分叉、导出为 Markdown、调用方追加项、归档、删除。
 */
import type { TFunction } from "i18next";
import {
  FileDown,
  Folder,
  FolderMinus,
  GitBranch,
  MessageSquarePlus,
  Pencil,
  Pin,
  Split,
  Trash2,
} from "../../../shared/ui/icons";
import type { Thread } from "../../../entities/chat/types";
import { exportThreadMarkdown } from "../../../features/chat/markdown-export/exportThreadMarkdown";
import { referenceThreadInNewChat } from "../../../features/chat/threadReference";
import { useChatStore } from "../../../stores/chatStore";
import { lastAssistantTurnId } from "../../../stores/chatActions/threadForkAction";
import { createFolderEntry } from "../../../features/chat/sidebarSelection/selectionMenuEntries";
import type { SidebarMenuEntry, SidebarMenuItem } from "./SidebarContextMenu";

const MENU_ICON_SIZE = 13;

/** 侧栏里的对话多半还没载入消息：先载入历史，再按最后一个已结束的回答分叉整条对话。 */
async function forkFromSidebar(threadId: string, worktree: boolean): Promise<void> {
  const chat = useChatStore.getState();
  await chat.ensureThreadHydrated(threadId);
  const state = useChatStore.getState();
  const anchor = lastAssistantTurnId(
    state.segmentsByThread[threadId] ?? [],
    state.streamingByThread[threadId]?.turnId,
  );
  if (!anchor) return;
  await state.forkThread(threadId, anchor, worktree ? { worktree: true } : undefined);
}

export interface ThreadMenuParams {
  thread: Thread;
  displayTitle: string;
  t: TFunction<"workspace">;
  canFork: boolean;
  moveTargets?: { id: string; name: string }[];
  currentFolderId: string | null;
  onMoveToFolder?: (threadId: string, folderId: string | null) => void;
  onTogglePin: (id: string, isPinned: boolean) => void;
  onStartRename: () => void;
  onDelete: (id: string) => void;
  /** 新建分组并把这条对话放进去；不传（非项目抽屉 / 置顶对话）则不显示。 */
  onCreateFolder?: () => void;
  /** 调用方追加在「删除」前的菜单项（已按右键坐标生成）。 */
  extraEntries: SidebarMenuEntry[];
  /** 「在新窗口中打开 / 切换到所在窗口」，紧跟「引用到新对话」。 */
  windowEntry?: SidebarMenuItem;
  /** 「归档对话」，与删除同在最后一组。 */
  archiveEntry?: SidebarMenuItem;
}

function moveEntriesOf({
  thread,
  t,
  moveTargets,
  currentFolderId,
  onMoveToFolder,
  onCreateFolder,
}: ThreadMenuParams): SidebarMenuEntry[] {
  const entries: SidebarMenuEntry[] = onCreateFolder ? [createFolderEntry(t, onCreateFolder)] : [];
  if (!onMoveToFolder) return entries;
  for (const folder of moveTargets ?? []) {
    if (folder.id === currentFolderId) continue;
    entries.push({
      key: `move:${folder.id}`,
      icon: <Folder size={MENU_ICON_SIZE} />,
      label: t("sidebar.moveToFolder", { name: folder.name }),
      onSelect: () => onMoveToFolder(thread.id, folder.id),
    });
  }
  if (currentFolderId) {
    entries.push({
      key: "move:root",
      icon: <FolderMinus size={MENU_ICON_SIZE} />,
      label: t("sidebar.moveOutOfFolder"),
      onSelect: () => onMoveToFolder(thread.id, null),
    });
  }
  return entries;
}

type ThreadEntryParams = Pick<
  ThreadMenuParams,
  "thread" | "t" | "onTogglePin" | "onStartRename" | "onDelete"
>;

/** 置顶 / 取消置顶。侧栏与岛切换器共用。 */
export function pinThreadEntry({ thread, t, onTogglePin }: ThreadEntryParams): SidebarMenuItem {
  return {
    key: "pin",
    icon: <Pin size={MENU_ICON_SIZE} className={thread.isPinned ? "fill-current" : ""} />,
    label: thread.isPinned ? t("thread.unpin") : t("thread.pin"),
    onSelect: () => onTogglePin(thread.id, !thread.isPinned),
  };
}

/** 重命名（调用方负责切到行内输入框）。 */
export function renameThreadEntry({ t, onStartRename }: ThreadEntryParams): SidebarMenuItem {
  return {
    key: "rename",
    icon: <Pencil size={MENU_ICON_SIZE} />,
    label: t("thread.rename"),
    onSelect: onStartRename,
  };
}

/** 删除（调用方负责先弹确认）。 */
export function deleteThreadEntry({ thread, t, onDelete }: ThreadEntryParams): SidebarMenuItem {
  return {
    key: "delete",
    icon: <Trash2 size={MENU_ICON_SIZE} />,
    label: t("thread.delete"),
    onSelect: () => onDelete(thread.id),
    danger: true,
  };
}

export function buildThreadMenuEntries(params: ThreadMenuParams): SidebarMenuEntry[] {
  const { thread, displayTitle, t, canFork } = params;
  const moveEntries = moveEntriesOf(params);
  return [
    pinThreadEntry(params),
    renameThreadEntry(params),
    ...(moveEntries.length > 0 ? [null, ...moveEntries] : []),
    {
      key: "referenceInNewChat",
      icon: <MessageSquarePlus size={MENU_ICON_SIZE} />,
      label: t("thread.referenceInNewChat"),
      onSelect: () =>
        referenceThreadInNewChat({
          id: thread.id,
          title: displayTitle,
          workspaceUuid: thread.workspaceUuid,
        }),
    },
    params.windowEntry ?? false,
    canFork && null,
    canFork && {
      key: "fork",
      icon: <Split size={MENU_ICON_SIZE} />,
      label: t("tabMenu.forkThread"),
      onSelect: () => void forkFromSidebar(thread.id, false),
    },
    canFork &&
      Boolean(thread.workspaceUuid) && {
        key: "forkWorktree",
        icon: <GitBranch size={MENU_ICON_SIZE} />,
        label: t("tabMenu.forkThreadWorktree"),
        onSelect: () => void forkFromSidebar(thread.id, true),
      },
    // 导出不受 canFork 控制：没有已完成的回答时分叉组不出现，导出仍要能用，所以自己带分隔线。
    null,
    {
      key: "exportMarkdown",
      icon: <FileDown size={MENU_ICON_SIZE} />,
      label: t("thread.exportMarkdown"),
      onSelect: () => void exportThreadMarkdown(thread),
    },
    ...params.extraEntries,
    null,
    params.archiveEntry ?? false,
    deleteThreadEntry(params),
  ];
}
