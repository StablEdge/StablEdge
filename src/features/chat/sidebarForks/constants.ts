/** 侧栏 fork 树的样式与时长常量（设计稿 uiux-1105/fork-sidebar）。 */

/**
 * fork 子分组：竖线用语义 hairline，悬停子行时加深；拖出时变虚线。
 * 竖线位置（父行图标中线）按父行 depth 另取 SIDEBAR_NESTED_RAIL_CLASS（workspaceSidebar/sidebarRowDepth.ts）。
 */
export const FORK_KIDS_CLASS =
  "space-y-0.5 border-l border-line-hairline transition-colors has-[[data-fork-kid]:hover]:border-fg-subtle data-[leaving=true]:border-dashed";
/**
 * 悬停 fork 子行时父行一起亮悬停底（用户 11-07 05:20：同模型级联菜单，进入子列后母列仍高亮）。
 * 纯 CSS：分组容器标 `group/fork`，父行读 `:has([data-fork-kid]:hover)`。
 */
export const FORK_PARENT_KID_HOVER_CLASS =
  "group-has-[[data-fork-kid]:hover]/fork:bg-surface-hover";
export const FORK_GROUP_CLASS = "group/fork space-y-0.5";
/** 行尾展开 / 收起钮：收起时显示子对话数 + chevron，展开时 chevron 转向下。 */
export const FORK_TOGGLE_CLASS =
  "flex h-5 shrink-0 items-center gap-0.5 rounded px-1 text-micro tabular-nums text-fg-muted transition-colors hover:bg-surface-active hover:text-fg";
export const FORK_CHEVRON_CLASS = "shrink-0 transition-transform reduce-motion:transition-none";
export const FORK_CHEVRON_OPEN_CLASS = "rotate-90";
export const FORK_CHEVRON_SIZE = 12;
/** 拖出分组时的释放落点：蓝线 + 「松开：释放为独立对话」，只在越过分组边界时显示。 */
export const FORK_RELEASE_LINE_CLASS =
  "relative mx-1.5 hidden h-0.5 rounded-full bg-brand data-[drop-active=true]:mb-5 data-[drop-active=true]:block";
export const FORK_RELEASE_HINT_CLASS =
  "absolute left-1 top-1 whitespace-nowrap px-1 text-micro text-brand";
/** 临时保留行（当前对话不在最近 N 条里）左侧的品牌色竖线（设计稿 `.row.keep`）。 */
export const KEEP_ROW_CLASS = "shadow-[inset_2px_0_0_var(--wna-primary)]";
/** 临时保留行上方的灰字提示，与对话标题同列。 */
export const KEEP_HINT_CLASS = "pb-1 pr-2 pt-0.5 text-micro text-fg-subtle";
/**
 * 「加载更多 / 收起」行：带图标（chevron 在 18 图标格里）+ gap-3；左内边距按所在列表的 depth 另取，
 * 图标左缘与同层对话行的图标左缘、无图标对话的文字左缘同列。
 */
export const LOAD_MORE_CLASS =
  "flex h-7 w-full items-center gap-3 rounded-lg pr-2.5 text-left text-caption text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg";
/** 置顶区与最近对话之间的细分隔线（设计稿 `.pinsep`）。 */
export const PINNED_DIVIDER_CLASS = "mx-2.5 my-1 h-px bg-chat-divider";
/** 释放后的可撤销提示条停留时长（样式见共用的 `shared/ui/UndoToast`）。 */
export const FORK_RELEASE_TOAST_MS = 5000;
