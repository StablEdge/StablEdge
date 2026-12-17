/**
 * 多选时对话行的右键菜单：只留能整批做的事——创建分组、移动到分组、删除。
 * 单选专属项（置顶、重命名、引用、分叉、导出 …）不出现。
 */
import type { TFunction } from "i18next";
import { Folder, FolderPlus, Trash2 } from "../../../shared/ui/icons";
import type { SidebarMenuEntry } from "../../../components/Layout/workspaceSidebar/SidebarContextMenu";
import { SELECTION_MENU_ICON_SIZE } from "./constants";
import { useSidebarBatchDeleteStore } from "./sidebarSelectionStore";

/** 单条对话菜单里的「创建分组」：没有可建组的范围（非项目抽屉 / 置顶对话）时省略。 */
export function createFolderEntry(
  t: TFunction<"workspace">,
  onCreate: (() => void) | undefined,
): SidebarMenuEntry {
  return (
    onCreate !== undefined && {
      key: "createFolder",
      icon: <FolderPlus size={SELECTION_MENU_ICON_SIZE} />,
      label: t("thread.createFolder"),
      onSelect: onCreate,
    }
  );
}

export interface BatchMenuParams {
  ids: string[];
  t: TFunction<"workspace">;
  onCreateFolder?: () => void;
  moveTargets?: { id: string; name: string }[];
  /** 把整批里能分组的对话移进目标分组；不传则不出现移动项。 */
  onMoveAll?: (folderId: string) => void;
}

export function buildBatchMenuEntries({
  ids,
  t,
  onCreateFolder,
  moveTargets,
  onMoveAll,
}: BatchMenuParams): SidebarMenuEntry[] {
  const moveEntries: SidebarMenuEntry[] = onMoveAll
    ? (moveTargets ?? []).map((folder) => ({
        key: `move:${folder.id}`,
        icon: <Folder size={SELECTION_MENU_ICON_SIZE} />,
        label: t("sidebar.moveToFolder", { name: folder.name }),
        onSelect: () => onMoveAll(folder.id),
      }))
    : [];
  const groupEntries = [createFolderEntry(t, onCreateFolder), ...moveEntries].filter(Boolean);
  return [
    ...groupEntries,
    groupEntries.length > 0 && null,
    {
      key: "deleteSelected",
      icon: <Trash2 size={SELECTION_MENU_ICON_SIZE} />,
      label: t("thread.deleteSelected", { count: ids.length }),
      onSelect: () => useSidebarBatchDeleteStore.getState().request(ids),
      danger: true,
    },
  ];
}
