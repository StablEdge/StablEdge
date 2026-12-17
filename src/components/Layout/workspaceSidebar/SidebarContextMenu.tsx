import type { ReactNode } from "react";
import {
  CONTEXT_MENU_COMPACT_WIDTH_CLASS,
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_Z_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
} from "../../../shared/ui/overlay";
import {
  useHoldSidebarFloating,
  useSidebarFloatingStore,
} from "../../../stores/sidebarFloatingStore";
import { SIDEBAR_MENU_SELECT_HOLD_MS } from "./constants";
import type { MenuAnchor } from "./useSidebarContextMenu";

export interface SidebarMenuItem {
  key: string;
  icon: ReactNode;
  label: string;
  onSelect: () => void;
  danger?: boolean;
  /** 置灰不可点；配合 `title` 说明原因（如「对话正在运行，结束后再归档」）。 */
  disabled?: boolean;
  /** 悬停说明。 */
  title?: string;
}

/** 置灰项不要悬停底，也不接收点击；用 aria-disabled 而非 disabled，悬停说明才能出来。 */
const SIDEBAR_MENU_ITEM_DISABLED_CLASS = "cursor-not-allowed opacity-50 hover:bg-transparent";

/** `null` 渲染为分隔线；调用方可用 `false` 条件省略某项。 */
export type SidebarMenuEntry = SidebarMenuItem | null | false;

export function SidebarContextMenu({
  anchor,
  onClose,
  entries,
  layerClassName = CONTEXT_MENU_Z_CLASS,
}: {
  anchor: MenuAnchor | null;
  onClose: () => void;
  entries: SidebarMenuEntry[];
  /** 层级 class；从下拉浮层里打开时要压过浮层（如岛的对话切换列表）。 */
  layerClassName?: string;
}) {
  // 菜单 portal 在悬浮抽屉之外：指针移向菜单项的途中抽屉会先收起，把菜单连同回调一起卸掉。
  useHoldSidebarFloating(anchor !== null);
  if (!anchor) return null;
  const visible = entries.filter((entry): entry is SidebarMenuItem | null => entry !== false);
  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pointerAnchor={anchor}
      className={`${layerClassName} ${CONTEXT_MENU_COMPACT_WIDTH_CLASS}`}
    >
      {visible.map((entry, index) =>
        entry === null ? (
          <div key={`divider-${index}`} className={CONTEXT_MENU_DIVIDER_CLASS} />
        ) : (
          <button
            key={entry.key}
            type="button"
            role="menuitem"
            aria-disabled={entry.disabled || undefined}
            title={entry.title}
            className={`${contextMenuItemClass({ danger: entry.danger })} ${
              entry.disabled ? SIDEBAR_MENU_ITEM_DISABLED_CLASS : ""
            }`}
            onClick={() => {
              if (entry.disabled) return;
              const { hold, release } = useSidebarFloatingStore.getState();
              hold();
              window.setTimeout(release, SIDEBAR_MENU_SELECT_HOLD_MS);
              onClose();
              // 等菜单卸载、焦点归还之后再执行：否则「重命名」刚聚焦的输入框会被抢走焦点，
              // 立刻触发 blur 提交。
              setTimeout(entry.onSelect, 0);
            }}
          >
            <span className="flex w-4 shrink-0 justify-center">{entry.icon}</span>
            {entry.label}
          </button>
        ),
      )}
    </ContextMenuShell>
  );
}
