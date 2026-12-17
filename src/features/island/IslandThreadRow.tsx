import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MessageSquare, MoreHorizontal, Pin } from "../../shared/ui/icons";
import type { Thread } from "../../entities/chat/types";
import { CONTEXT_MENU_OVERLAY_Z_CLASS } from "../../shared/ui/overlay";
import { useChatStore } from "../../stores/chatStore";
import { isDefaultThreadTitle } from "../../stores/chatActions/threadTitle";
import { SidebarContextMenu } from "../../components/Layout/workspaceSidebar/SidebarContextMenu";
import { useSidebarContextMenu } from "../../components/Layout/workspaceSidebar/useSidebarContextMenu";
import {
  deleteThreadEntry,
  pinThreadEntry,
  renameThreadEntry,
} from "../../components/Layout/workspaceSidebar/threadMenuEntries";
import { useIslandEscapeLayer } from "./islandEscape";
import {
  ISLAND_SWITCHER_ICON_SIZE,
  ISLAND_SWITCHER_ITEM_CLASS,
  ISLAND_SWITCHER_MORE_CLASS,
  ISLAND_SWITCHER_ROW_ACTIVE_CLASS,
  ISLAND_SWITCHER_ROW_CLASS,
  ISLAND_SWITCHER_ROW_IDLE_CLASS,
} from "./islandSwitcherConstants";
import { islandThreadDisplayTitle } from "./islandThreadTitle";
import { IslandThreadRenameInput } from "./IslandThreadRenameInput";
import { IslandThreadStatusBadge } from "./IslandThreadStatusBadge";
import { useIslandThreadStatus } from "./useIslandThreads";

/**
 * 切换列表的一行：点击切过去；悬停出 ⋯，右键或 ⋯ 打开精简菜单（置顶 / 重命名 / 删除）。
 * 删除只上报给切换器弹确认，确认框不能挂在会随列表一起卸掉的行里。
 */
export function IslandThreadRow({
  thread,
  active,
  onSelect,
  onRequestDelete,
}: {
  thread: Thread;
  active: boolean;
  onSelect: (id: string) => void;
  onRequestDelete: (thread: Thread, displayTitle: string) => void;
}) {
  const { t } = useTranslation("workspace");
  const menu = useSidebarContextMenu();
  const [editing, setEditing] = useState(false);
  const status = useIslandThreadStatus(thread.id);
  const title = islandThreadDisplayTitle(thread);
  const menuOpen = menu.anchor !== null;
  useIslandEscapeLayer(menuOpen, menu.close);

  const rowClass = `${ISLAND_SWITCHER_ROW_CLASS} ${
    active ? ISLAND_SWITCHER_ROW_ACTIVE_CLASS : ISLAND_SWITCHER_ROW_IDLE_CLASS
  }`;

  if (editing) {
    return (
      <div className={rowClass} data-thread-id={thread.id}>
        <IslandThreadRenameInput
          initialTitle={isDefaultThreadTitle(thread.title) ? "" : thread.title}
          onSubmit={(next) => void useChatStore.getState().renameThread(thread.id, next)}
          onDone={() => setEditing(false)}
        />
      </div>
    );
  }

  const entryParams = {
    thread,
    t,
    onTogglePin: (id: string, pinned: boolean) =>
      void useChatStore.getState().toggleThreadPin(id, pinned),
    onStartRename: () => setEditing(true),
    onDelete: () => onRequestDelete(thread, title),
  };

  return (
    <div className={rowClass} data-thread-id={thread.id} onContextMenu={menu.openFromEvent}>
      <button
        type="button"
        role="menuitem"
        aria-current={active || undefined}
        title={title}
        className={ISLAND_SWITCHER_ITEM_CLASS}
        onClick={() => onSelect(thread.id)}
      >
        {thread.isPinned ? (
          <Pin size={ISLAND_SWITCHER_ICON_SIZE} className="shrink-0 text-fg-muted" />
        ) : (
          <MessageSquare size={ISLAND_SWITCHER_ICON_SIZE} className="shrink-0 text-fg-muted" />
        )}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <IslandThreadStatusBadge status={status} />
      </button>
      <button
        type="button"
        aria-label={t("thread.more")}
        title={t("thread.more")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className={ISLAND_SWITCHER_MORE_CLASS}
        onClick={menu.openFromEvent}
      >
        <MoreHorizontal size={ISLAND_SWITCHER_ICON_SIZE} />
      </button>
      <SidebarContextMenu
        anchor={menu.anchor}
        onClose={menu.close}
        layerClassName={CONTEXT_MENU_OVERLAY_Z_CLASS}
        entries={[
          pinThreadEntry(entryParams),
          renameThreadEntry(entryParams),
          null,
          deleteThreadEntry(entryParams),
        ]}
      />
    </div>
  );
}
