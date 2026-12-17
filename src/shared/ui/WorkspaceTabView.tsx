import type { PointerEvent, ReactNode } from "react";
import { ICON_SLOT, SlotIcon } from "./icons";
import { WorkspaceHeaderItem } from "./WorkspaceHeader";

export interface WorkspaceTabItem {
  id: string;
  title: string;
  active: boolean;
  icon?: ReactNode;
  tooltip?: string;
  titleClassName?: string;
  dirty?: boolean;
  dirtyTitle?: string;
  /** 固定标签：关闭钮换成常显的图钉（点击取消固定），中键不关闭。 */
  pinned?: boolean;
  /** 标题后的附加标记（徽标、状态点等），不影响拖拽命中。 */
  trailing?: ReactNode;
  /** 放在标签组外框里（如主从标签组）：未选中时不画自己的底色。 */
  grouped?: boolean;
}

/** 拖拽合并悬停时目标标签的标记：ok=可合并（品牌描边），bad=不可合并（危险描边）。 */
export type TabMergeMark = "ok" | "bad";

const MERGE_MARK_CLASS: Record<TabMergeMark, string> = {
  ok: "ring-2 ring-inset ring-brand",
  bad: "ring-2 ring-inset ring-danger",
};
const DIRTY_DOT_CLASS = "h-1.5 w-1.5 rounded-full bg-brand-500";

export interface WorkspaceTabViewProps {
  tab: WorkspaceTabItem;
  dragging: boolean;
  mergeMark: TabMergeMark | null;
  closeTitle: string;
  unpinTitle?: string;
  onClick: () => void;
  onDoubleClick?: () => void;
  onClose: () => void;
  onUnpin?: () => void;
  onContextMenu?: (anchor: { x: number; y: number }) => void;
  onPointerDown: (e: PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (e: PointerEvent<HTMLDivElement>) => void;
}

/** 标签栏里的一枚标签：标题、关闭 / 图钉、脏标记；拖拽与菜单交给外层。 */
export function WorkspaceTabView({
  tab,
  dragging,
  mergeMark,
  closeTitle,
  unpinTitle,
  onClick,
  onDoubleClick,
  onClose,
  onUnpin,
  onContextMenu,
  onPointerDown,
  onPointerMove,
  onPointerUp,
}: WorkspaceTabViewProps) {
  const markClass = mergeMark ? MERGE_MARK_CLASS[mergeMark] : "";
  return (
    <WorkspaceHeaderItem
      data-workspace-tab-id={tab.id}
      data-merge-target={mergeMark ?? undefined}
      active={tab.active}
      grouped={tab.grouped}
      interactive
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onMouseDown={(e) => {
        // 阻止中键进入浏览器的自动滚动模式。
        if (e.button === 1) e.preventDefault();
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        if (!tab.pinned) onClose();
      }}
      onContextMenu={
        onContextMenu
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              onContextMenu({ x: e.clientX, y: e.clientY });
            }
          : undefined
      }
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDragStart={(e) => e.preventDefault()}
      title={tab.tooltip ?? tab.title}
      className={`${dragging ? "opacity-30" : ""} ${markClass}`}
    >
      {tab.icon}
      <span className={`min-w-0 flex-1 truncate text-body ${tab.titleClassName ?? ""}`}>
        {tab.title}
      </span>
      {tab.trailing}
      <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
        {tab.pinned ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onUnpin?.();
            }}
            className="absolute inset-0 flex items-center justify-center rounded text-fg-muted transition-colors hover:bg-surface-active hover:text-fg"
            title={unpinTitle}
            aria-label={unpinTitle}
            data-testid="workspace-tab-unpin"
          >
            {tab.dirty ? (
              <span className={DIRTY_DOT_CLASS} title={tab.dirtyTitle} />
            ) : (
              <SlotIcon slot={ICON_SLOT.TAB_PINNED} size={11} className="rotate-45" />
            )}
          </button>
        ) : (
          <>
            {tab.dirty && (
              <span
                className={`${DIRTY_DOT_CLASS} transition-opacity group-hover:opacity-0`}
                title={tab.dirtyTitle}
              />
            )}
            <button
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
              className="absolute inset-0 flex items-center justify-center rounded text-fg-muted opacity-0 transition-opacity hover:bg-surface-active group-hover:opacity-100"
              title={closeTitle}
            >
              <SlotIcon slot={ICON_SLOT.TAB_CLOSE} size={12} />
            </button>
          </>
        )}
      </span>
    </WorkspaceHeaderItem>
  );
}

/** 拖拽影子：跟随指针的半透明标签副本。 */
export function WorkspaceTabGhost({
  tab,
  x,
  y,
  width,
}: {
  tab: WorkspaceTabItem;
  x: number;
  y: number;
  width: number | undefined;
}) {
  return (
    <div
      className="fixed pointer-events-none z-50 flex h-8 items-center gap-1.5 rounded-lg px-3 bg-surface-active text-fg shadow-xl border border-line opacity-90"
      style={{ left: x, top: y, width }}
    >
      {tab.icon}
      <span className={`min-w-0 flex-1 truncate text-body ${tab.titleClassName ?? ""}`}>
        {tab.title}
      </span>
      <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
        {tab.dirty && <span className={DIRTY_DOT_CLASS} />}
      </span>
    </div>
  );
}
