import { OverlayShell, type OverlayShellProps } from "./OverlayShell";

export type ContextMenuShellProps = Omit<OverlayShellProps, "trigger">;

export const CONTEXT_MENU_PANEL_CLASS =
  "overflow-y-auto rounded-popover border border-line bg-surface-overlay p-1.5 shadow-xl";

export const CONTEXT_MENU_DIVIDER_CLASS = "my-1 h-px bg-line";

/** 右键菜单统一最小宽度，用 rem 以跟随全局字号缩放。 */
export const CONTEXT_MENU_MIN_WIDTH_CLASS = "min-w-[13.5rem]";

/** 侧栏（紧凑）菜单：对话历史 / 项目树这类条目短、项少的场景。 */
export const CONTEXT_MENU_COMPACT_WIDTH_CLASS = "min-w-[168px]";

/** 文件树菜单：带快捷键提示的列，需要更宽的右侧留白。 */
export const CONTEXT_MENU_WIDE_WIDTH_CLASS = "min-w-[240px]";

/** 标签右键菜单：左文案右提示，比紧凑菜单略宽。 */
export const CONTEXT_MENU_TAB_WIDTH_CLASS = "min-w-[220px]";

/** 常规右键菜单层级（受单元格 / 抽屉影响，需要压低时用它）。 */
export const CONTEXT_MENU_Z_CLASS = "z-50";

/** 需要盖住对话区浮层的右键菜单（标签菜单、对话资源菜单）的层级。 */
export const CONTEXT_MENU_OVERLAY_Z_CLASS = "z-[10001]";

const CONTEXT_MENU_ITEM_BASE =
  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-body transition-colors disabled:cursor-not-allowed disabled:opacity-40";

export function contextMenuItemClass({ danger = false }: { danger?: boolean } = {}): string {
  return danger
    ? `${CONTEXT_MENU_ITEM_BASE} text-danger hover:bg-danger-soft`
    : `${CONTEXT_MENU_ITEM_BASE} text-fg-secondary hover:bg-surface-hover`;
}

/**
 * 带标准 panel chrome 的右键菜单壳；以 pointer 坐标构造 Floating UI virtual reference。
 * 右键菜单本来就可以盖到任何位置，一打开就让内置浏览器让位（`fullscreen`）。
 */
export function ContextMenuShell({ className, ...props }: ContextMenuShellProps) {
  return (
    <OverlayShell
      placement="right-start"
      offset={2}
      role="menu"
      fullscreen
      className={`${CONTEXT_MENU_PANEL_CLASS} ${className ?? ""}`}
      {...props}
    />
  );
}
