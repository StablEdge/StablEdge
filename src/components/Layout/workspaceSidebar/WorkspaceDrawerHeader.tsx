/**
 * 抽屉头（CI/CD、全局、项目）：与一级导航同一套 px-3 + gap-3 + 18 图标格，标题 text-caption。
 * 行尾是状态位、联调组的「小眼睛」（显示 / 隐藏成员项目）与「＋」新建对话；标题后的 (数量) 旁不再画展开箭头，展开 / 收起由图标变化表示
 * （本地项目 Folder ↔ FolderOpen）。右键菜单与行内重命名也在这里。
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ICON_SLOT, SlotIcon } from "../../../shared/ui/icons";
import { ActivityIndicator } from "../../../shared/ui/ActivityIndicator";
import { rootDropZoneProps } from "../../../features/chat/sidebarFolders/sidebarDropTarget";
import type { WorkspaceSortBinding } from "../../../features/workspace-order/useWorkspaceSortList";
import { CompositeMembersToggle } from "../../../features/chat/sidebarComposite/CompositeMembersToggle";
import { RelocateAlertButton } from "../../../features/workspace-relocate/RelocateAlertButton";
import { SidebarContextMenu } from "./SidebarContextMenu";
import { useSidebarContextMenu } from "./useSidebarContextMenu";
import {
  SIDEBAR_DRAWER_ACTION_BUTTON_CLASS,
  SIDEBAR_DRAWER_ACTION_ICON_SIZE,
  SIDEBAR_DRAWER_HEADER_CLASS,
  SIDEBAR_DROP_ACTIVE_CLASS,
  SIDEBAR_PIN_MARK_CLASS,
  SIDEBAR_PIN_MARK_SIZE,
  SIDEBAR_ROW_IDLE_CLASS,
  SIDEBAR_ROW_MENU_OPEN_CLASS,
} from "./constants";
import { DrawerIconCell, DrawerKindIcon } from "./DrawerKindIcon";
import { DrawerRenameForm } from "./DrawerRenameForm";
import { drawerMenuEntries } from "./drawerMenuEntries";
import type { WorkspaceDrawerProject } from "./workspaceDrawerProject";
import { SIDEBAR_DRAWER_HEADER_CURRENT_CLASS } from "./sidebarCurrentBlock";

interface WorkspaceDrawerHeaderProps {
  title: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  onCreateThread?: () => void;
  onNewFolder?: () => void;
  isRunning: boolean;
  hasUnread: boolean;
  icon?: ReactNode;
  project?: WorkspaceDrawerProject;
  workspaceUuid?: string;
  sort?: WorkspaceSortBinding;
  /** 当前对话所在的抽屉（整块高亮）：标题不透明、用 `--sidebar-fg`。 */
  isCurrent?: boolean;
  /** 标题后的弱化附注（如「· 已归档，切走后隐藏」）。 */
  titleNote?: string;
  /** 抽屉里有未读时传：菜单「全部标为已读」。 */
  onMarkAllRead?: () => void;
  /** 联调组小眼睛是否睁开（显示成员项目）；只有 `project.composite` 存在时才渲染小眼睛。 */
  membersShown?: boolean;
  onToggleMembers?: () => void;
}

export function WorkspaceDrawerHeader({
  title,
  count,
  expanded,
  onToggle,
  onCreateThread,
  onNewFolder,
  isRunning,
  hasUnread,
  icon,
  project,
  workspaceUuid,
  sort,
  isCurrent = false,
  titleNote,
  onMarkAllRead,
  membersShown = false,
  onToggleMembers,
}: WorkspaceDrawerHeaderProps) {
  const { t } = useTranslation("workspace");
  const [isEditing, setIsEditing] = useState(false);
  const menu = useSidebarContextMenu();

  if (isEditing && project) {
    return (
      <DrawerRenameForm
        title={title}
        onRename={project.onRename}
        onDone={() => setIsEditing(false)}
      />
    );
  }

  return (
    <div
      className={`group flex items-center gap-1 rounded-lg ${SIDEBAR_DROP_ACTIVE_CLASS}`}
      data-testid="workspace-drawer-header"
      {...(project && workspaceUuid ? rootDropZoneProps(workspaceUuid) : {})}
      {...sort?.handle}
      onContextMenu={
        project || onCreateThread || onMarkAllRead ? menu.openFromEvent : (e) => e.preventDefault()
      }
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
        className={`${SIDEBAR_DRAWER_HEADER_CLASS} ${
          menu.anchor
            ? SIDEBAR_ROW_MENU_OPEN_CLASS
            : isCurrent
              ? SIDEBAR_DRAWER_HEADER_CURRENT_CLASS
              : SIDEBAR_ROW_IDLE_CLASS
        }`}
      >
        {project || !icon ? (
          <DrawerKindIcon project={project} expanded={expanded} />
        ) : (
          <DrawerIconCell>{icon}</DrawerIconCell>
        )}
        <span className="flex min-w-0 items-center gap-1.5">
          {project?.isPinned && (
            <SlotIcon
              slot={ICON_SLOT.SIDEBAR_PINNED}
              size={SIDEBAR_PIN_MARK_SIZE}
              className={SIDEBAR_PIN_MARK_CLASS}
            />
          )}
          {project?.availability === "unavailable" && (
            <RelocateAlertButton onRelocate={project.onRelocate} />
          )}
          <span className={`truncate ${isCurrent ? "" : "opacity-75"}`}>{title}</span>
          <span data-testid="workspace-drawer-count" className="shrink-0 text-micro opacity-50">
            ({count})
          </span>
          {titleNote && (
            <span
              data-testid="workspace-drawer-note"
              className="shrink-0 whitespace-nowrap text-micro font-normal text-fg-subtle"
            >
              {titleNote}
            </span>
          )}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <ActivityIndicator
            running={isRunning}
            unread={hasUnread}
            runningLabel={t("thread.running")}
          />
          {project?.composite && onToggleMembers && (
            <CompositeMembersToggle shown={membersShown} onToggle={onToggleMembers} />
          )}
          {onCreateThread && (
            <button
              type="button"
              data-testid="workspace-drawer-new-thread"
              title={t("sidebar.newConversation")}
              aria-label={t("sidebar.newConversation")}
              onClick={(e) => {
                e.stopPropagation();
                onCreateThread();
              }}
              onKeyDown={(e) => e.stopPropagation()}
              className={SIDEBAR_DRAWER_ACTION_BUTTON_CLASS}
            >
              <SlotIcon
                slot={ICON_SLOT.SIDEBAR_NEW_THREAD}
                size={SIDEBAR_DRAWER_ACTION_ICON_SIZE}
              />
            </button>
          )}
        </div>
      </div>
      <SidebarContextMenu
        anchor={menu.anchor}
        onClose={menu.close}
        entries={drawerMenuEntries({
          t,
          project,
          onCreateThread,
          onNewFolder,
          onStartRename: () => setIsEditing(true),
          onMarkAllRead,
        })}
      />
    </div>
  );
}
