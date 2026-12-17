import type { TFunction } from "i18next";
import {
  Archive,
  ArchiveRestore,
  CheckCheck,
  FolderPlus,
  FolderSearch,
  Pencil,
  Pin,
  Plug,
  Plus,
  Trash2,
  Users,
} from "../../../shared/ui/icons";
import type { SidebarMenuEntry } from "./SidebarContextMenu";
import { WORKSPACE_KIND_ICONS } from "./workspaceKindIcon";
import type { WorkspaceDrawerProject } from "./workspaceDrawerProject";

const MENU_ICON_SIZE = 13;

interface DrawerMenuOptions {
  t: TFunction<"workspace">;
  project?: WorkspaceDrawerProject;
  onCreateThread?: () => void;
  onNewFolder?: () => void;
  onStartRename: () => void;
  /** 抽屉里有未读时才传：把这个抽屉的对话全部标为已读。 */
  onMarkAllRead?: () => void;
}

/**
 * 抽屉头右键菜单：新建对话 / 子抽屉，全部标为已读，项目的重新定位（找不到文件夹时）、置顶、重命名、连接、成员、转换，
 * 最后一组是归档（暂留的已归档项目显示「恢复项目」）与「删除项目…」（设计稿 project-ui §3.1）。
 */
export function drawerMenuEntries({
  t,
  project,
  onCreateThread,
  onNewFolder,
  onStartRename,
  onMarkAllRead,
}: DrawerMenuOptions): SidebarMenuEntry[] {
  return [
    !!onCreateThread && {
      key: "new",
      icon: <Plus size={MENU_ICON_SIZE} />,
      label: t("sidebar.newConversation"),
      onSelect: () => onCreateThread?.(),
    },
    !!project &&
      !!onNewFolder && {
        key: "newFolder",
        icon: <FolderPlus size={MENU_ICON_SIZE} />,
        label: t("sidebar.newFolder"),
        onSelect: onNewFolder,
      },
    !!onMarkAllRead && {
      key: "markAllRead",
      icon: <CheckCheck size={MENU_ICON_SIZE} />,
      label: t("sidebar.markAllRead"),
      onSelect: onMarkAllRead,
    },
    (!!onCreateThread || !!onMarkAllRead) && !!project && null,
    !!project?.onRelocate && {
      key: "relocate",
      icon: <FolderSearch size={MENU_ICON_SIZE} />,
      label: t("relocate.menu"),
      onSelect: () => project?.onRelocate?.(),
    },
    !!project && {
      key: "pin",
      icon: <Pin size={MENU_ICON_SIZE} className={project.isPinned ? "fill-current" : ""} />,
      label: project.isPinned ? t("sidebar.unpin") : t("sidebar.pin"),
      onSelect: project.onTogglePin,
    },
    !!project && {
      key: "rename",
      icon: <Pencil size={MENU_ICON_SIZE} />,
      label: t("sidebar.rename"),
      onSelect: onStartRename,
    },
    !!project?.remote?.onEditConnection && {
      key: "ssh",
      icon: <Plug size={MENU_ICON_SIZE} />,
      label: t("sidebar.editSshConnection"),
      onSelect: () => project?.remote?.onEditConnection?.(),
    },
    !!project?.composite && {
      key: "members",
      icon: <Users size={MENU_ICON_SIZE} />,
      label: t("sidebar.compositeEditMembers"),
      onSelect: () => project?.composite?.onEditMembers(),
    },
    !!project?.onConvertToComposite && {
      key: "convert",
      icon: <WORKSPACE_KIND_ICONS.composite size={MENU_ICON_SIZE} />,
      label: t("sidebar.convertToComposite"),
      onSelect: () => project?.onConvertToComposite?.(),
    },
    !!project && null,
    !!project?.onRestore && {
      key: "restore",
      icon: <ArchiveRestore size={MENU_ICON_SIZE} />,
      label: t("sidebar.restoreProject"),
      onSelect: () => project?.onRestore?.(),
    },
    !!project?.onArchive && {
      key: "archive",
      icon: <Archive size={MENU_ICON_SIZE} />,
      label: t("sidebar.archiveProject"),
      onSelect: () => project?.onArchive?.(),
    },
    !!project && {
      key: "delete",
      icon: <Trash2 size={MENU_ICON_SIZE} />,
      label: t("sidebar.deleteProject"),
      onSelect: project.onDelete,
      danger: true,
    },
  ];
}
