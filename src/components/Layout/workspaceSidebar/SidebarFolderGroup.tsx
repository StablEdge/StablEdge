/**
 * 项目抽屉里的一个分组：只负责收纳对话。
 *
 * 标题行与项目抽屉头共用几何（18 图标格 + 16 图标 + gap-3、同行高），比项目行低一级；
 * 组内对话再低一级（层级见 sidebarRowDepth.ts）。
 * 名称 / 图标 / 颜色统一在 `SidebarFolderModal` 里改，这里只留入口。
 * 标题行同时是拖拽落点：把对话拖上来即移进本组（规则见 `sidebarDropTarget`）；
 * 也是整组换位的拖动手柄（见 `useSidebarFolderSort`）。
 */
import { useTranslation } from "react-i18next";
import { ICON_SLOT, Pencil, Pin, PinOff, SlotIcon, Trash2 } from "../../../shared/ui/icons";
import type { Thread } from "../../../entities/chat/types";
import { ActivityIndicator } from "../../../shared/ui/ActivityIndicator";
import { Collapse } from "../../../shared/ui/Collapse";
import { useChatStore } from "../../../stores/chatStore";
import { useRemoteTurnStore } from "../../../features/remote-control/remoteTurnStore";
import type { SidebarFolder } from "../../../features/chat/sidebarFolders/sidebarFolderStore";
import {
  folderColorClass,
  folderIcon,
} from "../../../features/chat/sidebarFolders/sidebarFolderAppearance";
import {
  folderDropZoneProps,
  type SidebarThreadDropResolver,
} from "../../../features/chat/sidebarFolders/sidebarDropTarget";
import type { SidebarFolderSortBinding } from "../../../features/chat/sidebarFolders/useSidebarFolderSort";
import { WORKSPACE_SORT_SOURCE_CLASS } from "../../../features/workspace-order/constants";
import {
  SIDEBAR_DRAWER_HEADER_LAYOUT_CLASS,
  SIDEBAR_DROP_ACTIVE_CLASS,
  SIDEBAR_PIN_MARK_CLASS,
  SIDEBAR_PIN_MARK_SIZE,
  SIDEBAR_ROW_IDLE_CLASS,
  SIDEBAR_ROW_MENU_OPEN_CLASS,
} from "./constants";
import { DrawerIconCell } from "./DrawerKindIcon";
import { SIDEBAR_ROW_ICON_SIZE } from "./rowGeometry";
import {
  childRowDepth,
  SIDEBAR_ROW_INDENT_CLASS,
  SidebarRowDepthContext,
  useSidebarRowDepth,
} from "./sidebarRowDepth";
import { SidebarContextMenu } from "./SidebarContextMenu";
import { useSidebarContextMenu } from "./useSidebarContextMenu";
import {
  SidebarThreadList,
  type SidebarFolderTarget,
  type SidebarThreadRowProps,
} from "./SidebarThreadList";

export function SidebarFolderGroup({
  workspaceUuid,
  folder,
  threads,
  expanded,
  onToggle,
  rowProps,
  moveTargets,
  onEdit,
  onTogglePin,
  onDelete,
  onMoveThread,
  resolveDropTarget,
  sort,
}: {
  workspaceUuid: string;
  folder: SidebarFolder;
  /** 组内对话（置顶的已由上层剔掉，始终留在项目根层）。 */
  threads: Thread[];
  expanded: boolean;
  onToggle: () => void;
  rowProps: SidebarThreadRowProps;
  moveTargets: SidebarFolderTarget[];
  onEdit: () => void;
  onTogglePin: () => void;
  onDelete: () => void;
  onMoveThread: (threadId: string, folderId: string | null) => void;
  resolveDropTarget: SidebarThreadDropResolver;
  /** 整组换位：整块标记 + 标题行手柄。 */
  sort?: SidebarFolderSortBinding;
}) {
  const { t } = useTranslation("workspace");
  const menu = useSidebarContextMenu();
  const depth = useSidebarRowDepth();
  const Icon = folderIcon(folder.icon);
  const iconClass = folderColorClass(folder.color);

  const isRunning = useChatStore((s) => threads.some((thread) => s.streamingByThread[thread.id]));
  const busyRemoteThreads = useRemoteTurnStore((s) => s.busyThreads);
  const remoteRunning = threads.some((thread) => busyRemoteThreads[thread.id]);
  const hasUnread = useChatStore((s) =>
    threads.some((thread) => s.completedUnreadThreadIds.includes(thread.id)),
  );

  return (
    <div
      className={`rounded-lg ${WORKSPACE_SORT_SOURCE_CLASS}`}
      data-testid="sidebar-folder-group"
      {...sort?.item}
    >
      <div
        className={`group flex items-center gap-1 rounded-lg ${SIDEBAR_DROP_ACTIVE_CLASS}`}
        data-testid="sidebar-folder-header"
        {...folderDropZoneProps(workspaceUuid, folder.id)}
        {...sort?.handle}
        onContextMenu={menu.openFromEvent}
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
          className={`${SIDEBAR_DRAWER_HEADER_LAYOUT_CLASS} ${SIDEBAR_ROW_INDENT_CLASS[depth]} ${
            menu.anchor ? SIDEBAR_ROW_MENU_OPEN_CLASS : SIDEBAR_ROW_IDLE_CLASS
          }`}
        >
          <DrawerIconCell>
            <Icon size={SIDEBAR_ROW_ICON_SIZE} className={`shrink-0 ${iconClass}`} />
          </DrawerIconCell>
          <span className="flex min-w-0 items-center gap-1.5">
            {folder.pinned && (
              <SlotIcon
                slot={ICON_SLOT.SIDEBAR_PINNED}
                size={SIDEBAR_PIN_MARK_SIZE}
                data-testid="sidebar-folder-pinned"
                className={SIDEBAR_PIN_MARK_CLASS}
              />
            )}
            <span className="truncate opacity-75">{folder.name}</span>
            <span className="flex shrink-0 items-center gap-0.5 text-micro opacity-50">
              ({threads.length})
              <SlotIcon
                slot={ICON_SLOT.SIDEBAR_FOLDER_CHEVRON}
                size={10}
                aria-hidden="true"
                className={`shrink-0 transition-transform duration-[220ms] ease-[cubic-bezier(0.2,0,0,1)] reduce-motion:transition-none ${
                  expanded ? "rotate-90" : ""
                }`}
              />
            </span>
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1">
            <ActivityIndicator
              running={isRunning || remoteRunning}
              unread={hasUnread}
              runningLabel={t("thread.running")}
            />
          </span>
        </div>
        <SidebarContextMenu
          anchor={menu.anchor}
          onClose={menu.close}
          entries={[
            {
              key: "edit",
              icon: <Pencil size={13} />,
              label: t("sidebar.folderRename"),
              onSelect: onEdit,
            },
            {
              key: "pin",
              icon: folder.pinned ? <PinOff size={13} /> : <Pin size={13} />,
              label: folder.pinned ? t("sidebar.unpin") : t("sidebar.folderPin"),
              onSelect: onTogglePin,
            },
            null,
            {
              key: "delete",
              icon: <Trash2 size={13} />,
              label: t("sidebar.folderDelete"),
              onSelect: onDelete,
              danger: true,
            },
          ]}
        />
      </div>
      <Collapse open={expanded}>
        <div className="mt-0.5 space-y-0.5">
          <SidebarRowDepthContext.Provider value={childRowDepth(depth)}>
            <SidebarThreadList
              threads={threads}
              rowProps={rowProps}
              emptyText={t("sidebar.folderEmpty")}
              moveTargets={moveTargets}
              currentFolderId={folder.id}
              onMoveThread={onMoveThread}
              resolveDropTarget={resolveDropTarget}
              className="space-y-0.5"
            />
          </SidebarRowDepthContext.Provider>
        </div>
      </Collapse>
    </div>
  );
}
