import { memo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, ICON_SLOT, SlotIcon, X } from "../../shared/ui/icons";
import type { Thread } from "../../entities/chat/types";
import { ChannelBrandIcon } from "../../features/remote-control/ChannelBrandIcon";
import { channelKindFromThreadId } from "../../features/remote-control/channelThreadId";
import { useChatStore } from "../../stores/chatStore";
import { canOfferThreadFork } from "../../stores/chatActions/threadForkAction";
import { useHoldSidebarFloating } from "../../stores/sidebarFloatingStore";
import { THREAD_TITLE_MAX_LENGTH } from "../../stores/chatActions/threadConstants";
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";
import type { SidebarThreadDropResolver } from "../../features/chat/sidebarFolders/sidebarDropTarget";
import { SIDEBAR_THREAD_ROW_SELECTED_CLASS } from "../../features/chat/sidebarSelection/constants";
import { buildBatchMenuEntries } from "../../features/chat/sidebarSelection/selectionMenuEntries";
import { useThreadRowSelection } from "../../features/chat/sidebarSelection/useThreadRowSelection";
import { ThreadOtherWindowMark } from "../../features/chat/sidebarWindow/ThreadOtherWindowMark";
import { threadWindowEntry } from "../../features/chat/sidebarWindow/threadWindowMenu";
import { useThreadOwnerWindow } from "../../features/multi-window/threadOwners";
import { useArchiveThreadEntry } from "../../features/workspace-archive/useArchiveThreadEntry";
import {
  SIDEBAR_DROP_ACTIVE_CLASS,
  SIDEBAR_ICON_CELL_CLASS,
  SIDEBAR_PIN_MARK_CLASS,
  SIDEBAR_PIN_MARK_SIZE,
  SIDEBAR_ROW_MENU_OPEN_CLASS,
  SIDEBAR_THREAD_ROW_ACTIVE_CLASS,
  SIDEBAR_THREAD_ROW_IDLE_CLASS,
} from "./workspaceSidebar/constants";
import {
  SIDEBAR_THREAD_ROW_BASE_CLASS,
  sidebarThreadTitleClass,
  useSidebarRowDepth,
} from "./workspaceSidebar/sidebarRowDepth";
import { threadLeadIcon } from "./workspaceSidebar/threadLeadIcon";
import {
  SIDEBAR_THREAD_ROW_ACTIVE_IN_BLOCK_CLASS,
  SIDEBAR_THREAD_ROW_IDLE_IN_BLOCK_CLASS,
  useInCurrentBlock,
} from "./workspaceSidebar/sidebarCurrentBlock";
import { SidebarContextMenu, type SidebarMenuEntry } from "./workspaceSidebar/SidebarContextMenu";
import { useSidebarContextMenu, type MenuAnchor } from "./workspaceSidebar/useSidebarContextMenu";
import { buildThreadMenuEntries } from "./workspaceSidebar/threadMenuEntries";
import { useThreadRename } from "./workspaceSidebar/useThreadRename";
import { SidebarThreadTail } from "./SidebarThreadTail";
import { useThreadRowDrag } from "./useThreadRowDrag";

interface SidebarThreadItemProps {
  thread: Thread;
  isActive: boolean;
  /** 标题后的弱化附注（如 CI/CD 对话所属项目名）。 */
  meta?: string;
  /** 行尾、紧挨运行指示的内容（如主对话收起时的状态点），画在行的 hover 框内。只放非交互元素。 */
  trailingSlot?: ReactNode;
  onSwitch: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onTogglePin: (id: string, isPinned: boolean) => void;
  /** 项目内「移动到子抽屉」的候选；不传时菜单里不出现这一组。 */
  moveTargets?: { id: string; name: string }[];
  /** 当前所在的子抽屉；根层为 `null`。 */
  currentFolderId?: string | null;
  onMoveToFolder?: (threadId: string, folderId: string | null) => void;
  /** 拖拽这条对话时，按光标位置解析侧栏落点（分组 / 项目根层 / 另一条对话）。 */
  resolveDropTarget?: SidebarThreadDropResolver;
  /** 行尾、标题按钮之外的内容（可交互），画在高亮框内、不进标题截断容器：窄时只截标题。 */
  actionSlot?: ReactNode;
  /**
   * 行首图标格的内容（如从对话状态点）；只放非交互元素。传了（含 `null`：主对话的网络钮叠在格上）
   * 就占格；不传时按静态类型取 threadLeadIcon，没有图标就不占格。
   */
  iconSlot?: ReactNode;
  /** 调用方追加在「删除」前的菜单项（如主从项），右键时按右键坐标生成。 */
  extraMenuEntries?: (threadId: string, anchor: MenuAnchor) => SidebarMenuEntry[];
  /** 子行（fork / 从对话）：左内边距让图标格起点落在父级文字起点上（sidebarRowDepth.ts）。 */
  nested?: boolean;
  /** 挂在原对话下的 fork 子行：行首画分叉图标，并标 `data-fork-kid` 供父行悬停联动。 */
  forkKid?: boolean;
  /** 状态位里一并汇总的对话（fork 分组收起时的子对话）。 */
  activityIds?: readonly string[];
  /** 行尾最后一格（fork 分组的展开 / 收起箭头），可交互。 */
  expandSlot?: ReactNode;
  /** 叠在行容器上的额外 class（临时保留行的品牌色竖线、父行悬停联动）。 */
  rowClassName?: string;
  /** 拖拽真正开始 / 结束时回调（fork 分组据此把竖线画成虚线、显示释放落点）。 */
  onDragStateChange?: (dragging: boolean) => void;
}

export const SidebarThreadItem = memo(function SidebarThreadItem({
  thread,
  isActive,
  meta,
  trailingSlot,
  actionSlot,
  onSwitch,
  onDelete,
  onRename,
  onTogglePin,
  moveTargets,
  currentFolderId = null,
  onMoveToFolder,
  resolveDropTarget,
  iconSlot,
  extraMenuEntries,
  nested = false,
  forkKid = false,
  activityIds,
  expandSlot,
  rowClassName = "",
  onDragStateChange,
}: SidebarThreadItemProps) {
  const { t } = useTranslation("workspace");
  // 编辑态放在 store 里：行被重挂载也不丢；失焦只在焦点真的移到页面别处时提交（0036，见 useThreadRename）。
  const rename = useThreadRename(thread, onRename);
  const isEditing = rename.isEditing;
  const menu = useSidebarContextMenu();
  const depth = useSidebarRowDepth();
  const inCurrentBlock = useInCurrentBlock();
  const selection = useThreadRowSelection(thread.id, onSwitch);
  /** 右键那一刻的批量范围：多于一条时弹批量菜单。 */
  const [menuIds, setMenuIds] = useState<string[]>([thread.id]);
  const openMenu = (e: React.MouseEvent<HTMLElement>) => {
    setMenuIds(selection.menuBatch());
    menu.openFromEvent(e);
  };
  // 悬浮抽屉里重命名时鼠标一移出抽屉就会收起并卸掉整个列表，输入框跟着消失。
  useHoldSidebarFloating(isEditing);

  const displayTitle = resolveThreadDisplayTitle(thread.title);
  const channelKind = channelKindFromThreadId(thread.id);
  // 占不占图标格只看行的静态类型，状态变化（置顶、运行、未读、拖拽）不让文字左右跳。
  const leadIcon = iconSlot !== undefined ? iconSlot : threadLeadIcon(thread, forkKid);
  const hasIconCell = iconSlot !== undefined || leadIcon !== null;
  const canFork = useChatStore((s) => menu.anchor !== null && canOfferThreadFork(s, thread.id));
  const ownerWindow = useThreadOwnerWindow(thread.id);
  const archiveEntry = useArchiveThreadEntry(thread, displayTitle, menu.anchor !== null, t);

  const onPointerDown = useThreadRowDrag({
    threadId: thread.id,
    displayTitle,
    resolveDropTarget,
    onDragStateChange,
    dragIds: selection.dragIds,
  });

  const menuEntries =
    menuIds.length > 1
      ? buildBatchMenuEntries({
          ids: menuIds,
          t,
          onCreateFolder: selection.createFolderFor(menuIds),
          moveTargets,
          onMoveAll: selection.moveAllFor(menuIds, onMoveToFolder),
        })
      : buildThreadMenuEntries({
          thread,
          displayTitle,
          t,
          canFork,
          moveTargets,
          currentFolderId,
          onMoveToFolder,
          onTogglePin,
          onStartRename: rename.start,
          onDelete,
          onCreateFolder: selection.createFolderFor([thread.id]),
          extraEntries:
            menu.anchor && extraMenuEntries ? extraMenuEntries(thread.id, menu.anchor) : [],
          windowEntry: threadWindowEntry(thread.id, ownerWindow, t),
          archiveEntry,
        });

  return (
    <div
      data-testid="sidebar-thread-item"
      data-thread-id={thread.id}
      data-fork-kid={forkKid || undefined}
      data-selected={selection.selected || undefined}
      aria-selected={selection.selected || undefined}
      onContextMenu={isEditing ? undefined : openMenu}
      className={`${SIDEBAR_THREAD_ROW_BASE_CLASS} ${SIDEBAR_DROP_ACTIVE_CLASS} ${
        selection.selected
          ? SIDEBAR_THREAD_ROW_SELECTED_CLASS
          : isActive
            ? inCurrentBlock
              ? SIDEBAR_THREAD_ROW_ACTIVE_IN_BLOCK_CLASS
              : SIDEBAR_THREAD_ROW_ACTIVE_CLASS
            : menu.anchor
              ? SIDEBAR_ROW_MENU_OPEN_CLASS
              : inCurrentBlock
                ? SIDEBAR_THREAD_ROW_IDLE_IN_BLOCK_CLASS
                : SIDEBAR_THREAD_ROW_IDLE_CLASS
      } ${rowClassName}`}
    >
      {isEditing ? (
        <form
          className="flex flex-1 items-center gap-1 min-w-0 px-2 py-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            rename.commit();
          }}
        >
          <input
            autoFocus
            {...rename.inputProps}
            value={rename.draft}
            maxLength={THREAD_TITLE_MAX_LENGTH}
            onChange={(e) => rename.setDraft(e.target.value)}
            onBlur={rename.onBlur}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                rename.cancel();
              }
            }}
            className="min-w-0 flex-1 rounded-md bg-surface px-2 py-1 text-body text-fg outline-none ring-1 ring-brand-200 dark:ring-brand-500/30"
          />
          <button
            type="submit"
            className="shrink-0 p-1 rounded-md text-sidebar group-hover:text-sidebar-hover hover:text-sidebar-hover hover:bg-green-50 dark:hover:bg-green-500/10 transition-colors"
            title={t("thread.saveName")}
            onMouseDown={(e) => e.preventDefault()}
          >
            <Check size={13} />
          </button>
          <button
            type="button"
            className="shrink-0 p-1 rounded-md text-sidebar group-hover:text-sidebar-hover hover:text-sidebar-hover hover:bg-surface-hover transition-colors"
            title={t("thread.cancelRename")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={rename.cancel}
          >
            <X size={13} />
          </button>
        </form>
      ) : (
        <>
          <button
            onClick={selection.onClick}
            onPointerDown={onPointerDown}
            draggable={false}
            title={meta ? `${displayTitle} · ${meta}` : displayTitle}
            className={sidebarThreadTitleClass(depth, nested)}
          >
            <div className="flex items-center gap-3 text-body-lg truncate">
              {/* 有图标的行：18 宽图标格起点 = indent(depth)；没有图标的行不占格，
                  文字起点同样是 indent(depth)，与同层图标左缘对齐（用户 11-08 16:09）。 */}
              {hasIconCell && (
                <span data-testid="sidebar-thread-icon-slot" className={SIDEBAR_ICON_CELL_CLASS}>
                  {leadIcon}
                </span>
              )}
              {/* 远端聊出来的对话与桌面端的混在一列，不标出来源就分不清是谁在说话。 */}
              {channelKind && <ChannelBrandIcon kind={channelKind} size={12} />}
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">{displayTitle}</span>
                {thread.isPinned && (
                  <SlotIcon
                    slot={ICON_SLOT.SIDEBAR_PINNED}
                    size={SIDEBAR_PIN_MARK_SIZE}
                    aria-hidden="true"
                    data-testid="sidebar-thread-pin"
                    className={SIDEBAR_PIN_MARK_CLASS}
                  />
                )}
                <ThreadOtherWindowMark ownerWindow={ownerWindow} t={t} />
              </span>
              {meta && (
                <span
                  data-testid="sidebar-thread-meta"
                  className="min-w-0 shrink-[2] truncate text-micro opacity-60"
                >
                  {meta}
                </span>
              )}
            </div>
          </button>
          <SidebarThreadTail
            threadId={thread.id}
            activityIds={activityIds}
            menuOpen={menu.anchor !== null}
            onOpenMenu={openMenu}
            onSwitch={selection.switchTo}
            trailingSlot={trailingSlot}
            actionSlot={actionSlot}
            expandSlot={expandSlot}
          />
          <SidebarContextMenu anchor={menu.anchor} onClose={menu.close} entries={menuEntries} />
        </>
      )}
    </div>
  );
});
