import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";
import { ActivityIndicator } from "../../shared/ui/ActivityIndicator";
import { SIDEBAR_ROW_ICON_SIZE } from "./workspaceSidebar/rowGeometry";
import { useThreadActivity } from "./useThreadActivity";

const TRAILING_SLOT_CLASS = "flex shrink-0 items-center";
const ACTION_SLOT_CLASS = "flex shrink-0 items-center gap-0.5";
/** 行尾「⋯」：只在悬停 / 键盘聚焦 / 菜单打开时出现，占的是标题的空间，状态位和箭头不动。 */
const MORE_BUTTON_CLASS =
  "shrink-0 items-center justify-center rounded-md p-0.5 text-fg-muted transition-colors hover:bg-surface-active hover:text-fg group-hover:flex focus-visible:flex";
const ROW_TAIL_CLASS = "flex shrink-0 items-center gap-1 pr-1.5";

interface SidebarThreadTailProps {
  threadId: string;
  /** 状态位里一并汇总的对话（fork 分组收起时的子对话）。 */
  activityIds?: readonly string[];
  /** 右键菜单已打开：「⋯」常显，不随悬停消失。 */
  menuOpen: boolean;
  onOpenMenu: (e: MouseEvent<HTMLElement>) => void;
  onSwitch: (id: string) => void;
  trailingSlot?: ReactNode;
  actionSlot?: ReactNode;
  expandSlot?: ReactNode;
}

/** 侧栏对话行的行尾，顺序（用户 04:43）：⋯ → 状态位 → 展开箭头。 */
export function SidebarThreadTail({
  threadId,
  activityIds,
  menuOpen,
  onOpenMenu,
  onSwitch,
  trailingSlot,
  actionSlot,
  expandSlot,
}: SidebarThreadTailProps) {
  const { t } = useTranslation("workspace");
  const { visible: _visible, ...activity } = useThreadActivity(threadId, activityIds);
  return (
    <span data-testid="sidebar-thread-tail" className={ROW_TAIL_CLASS}>
      <button
        type="button"
        data-testid="sidebar-thread-more"
        title={t("thread.more")}
        aria-label={t("thread.more")}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onOpenMenu}
        className={`${MORE_BUTTON_CLASS} ${menuOpen ? "flex" : "hidden"}`}
      >
        <SlotIcon
          slot={ICON_SLOT.SIDEBAR_THREAD_MORE}
          size={SIDEBAR_ROW_ICON_SIZE}
          aria-hidden="true"
        />
      </button>
      <span className="contents" onClick={() => onSwitch(threadId)}>
        <ActivityIndicator {...activity} />
        {trailingSlot !== undefined && (
          <span data-testid="sidebar-thread-trailing-slot" className={TRAILING_SLOT_CLASS}>
            {trailingSlot}
          </span>
        )}
      </span>
      {actionSlot !== undefined && (
        <span data-testid="sidebar-thread-action-slot" className={ACTION_SLOT_CLASS}>
          {actionSlot}
        </span>
      )}
      {expandSlot}
    </span>
  );
}
