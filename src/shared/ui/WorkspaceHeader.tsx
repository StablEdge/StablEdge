import type { HTMLAttributes, ReactNode } from "react";

/** 右侧操作区的标记属性：叠在标题头上的浮层（如对话内查找胶囊）据此贴边。 */
export const WORKSPACE_HEADER_ACTIONS_ATTR = "data-workspace-header-actions";

interface WorkspaceHeaderProps extends HTMLAttributes<HTMLDivElement> {
  rightActions?: ReactNode;
  contentClassName?: string;
}

/** 三栏工作区共用的标题头外壳：统一高度、内边距、底边框和操作区。 */
export function WorkspaceHeader({
  children,
  rightActions,
  className = "",
  contentClassName = "",
  ...props
}: WorkspaceHeaderProps) {
  return (
    <div
      {...props}
      className={`workspace-pane-header sd-system-ui relative flex shrink-0 items-center border-b border-line min-h-pane-header px-pane-header py-1.5 ${className}`}
    >
      <div className={`min-w-0 flex-1 ${contentClassName}`}>{children}</div>
      {rightActions ? (
        <div
          {...{ [WORKSPACE_HEADER_ACTIONS_ATTR]: "" }}
          className="relative ml-auto flex shrink-0 items-center gap-1 pl-2"
        >
          {rightActions}
        </div>
      ) : null}
    </div>
  );
}

/** 标题头标签的尺寸 / 布局；其他长得像标签的控件（如主从胶囊里的占位）在此基础上叠加修饰。 */
export const WORKSPACE_HEADER_ITEM_BASE_CLASS =
  "group relative flex h-8 max-w-[200px] select-none items-center gap-1.5 rounded-lg px-3 transition-colors";
export const WORKSPACE_HEADER_ITEM_ACTIVE_CLASS = "bg-surface-active text-fg";
/** 未选中标签的底色；标签组外框用它当整组底色。 */
export const WORKSPACE_HEADER_ITEM_IDLE_BG_CLASS = "bg-surface-elevated";
/** 放在标签组外框里的未选中标签：不自带底色，由外框统一给底。 */
export const WORKSPACE_HEADER_ITEM_GROUPED_IDLE_CLASS =
  "text-fg-muted hover:bg-surface-hover hover:text-fg-secondary";
export const WORKSPACE_HEADER_ITEM_IDLE_CLASS = `${WORKSPACE_HEADER_ITEM_IDLE_BG_CLASS} ${WORKSPACE_HEADER_ITEM_GROUPED_IDLE_CLASS}`;

interface WorkspaceHeaderItemProps extends HTMLAttributes<HTMLDivElement> {
  active?: boolean;
  interactive?: boolean;
  /** 在标签组外框里：未选中时不画自己的底色；选中态与普通标签一致。 */
  grouped?: boolean;
}

/** 标题头中的统一标签外观；静态面板标题与可切换编辑器标签共同复用。 */
export function WorkspaceHeaderItem({
  active = false,
  interactive = false,
  grouped = false,
  className = "",
  children,
  ...props
}: WorkspaceHeaderItemProps) {
  const idle = grouped
    ? WORKSPACE_HEADER_ITEM_GROUPED_IDLE_CLASS
    : WORKSPACE_HEADER_ITEM_IDLE_CLASS;
  return (
    <div
      {...props}
      className={`${WORKSPACE_HEADER_ITEM_BASE_CLASS} ${
        active ? WORKSPACE_HEADER_ITEM_ACTIVE_CLASS : idle
      } ${interactive ? "cursor-pointer touch-none" : ""} ${className}`}
    >
      {children}
    </div>
  );
}
