/**
 * 「/」能力菜单的样式。面板、行高、列表区、图钉直接沿用 `SkillSuggestMenu` 的常量（稿第 1 节
 * 「常量、行高、面板 class 照抄」），这里只放新增的 tab 行、分组标题、提示行、空状态、底栏。
 * 全部是语义 token；字号只用 text-micro（11）/ text-caption（12）/ text-body（13）。
 */

/** tab 行：底部分隔线，tab 之间 2px。 */
export const CAP_MENU_TABS_CLASS =
  "mb-1 flex shrink-0 items-center gap-0.5 border-b border-chat-divider px-0.5 pb-1.5";
export const CAP_MENU_TAB_CLASS =
  "inline-flex h-6 items-center gap-1 rounded px-2 text-caption text-fg-muted transition-colors hover:bg-chat-block hover:text-fg";
export const CAP_MENU_TAB_ON_CLASS = "bg-chat-selected font-medium text-chat-selected-fg";
export const CAP_MENU_TAB_COUNT_CLASS = "text-micro tabular-nums opacity-75";
export const CAP_MENU_TAB_ICON_SIZE = 12;
export const CAP_MENU_HINT_CLASS = "ml-auto pr-1 text-micro text-fg-subtle";

/** 分组标题「技能 (N)」：非首个分组上方多留 4px。 */
export const CAP_MENU_GROUP_CLASS =
  "flex shrink-0 items-center px-2.5 pb-1.5 pt-1 text-micro text-fg-subtle [&:not(:first-child)]:mt-1";

/** 工具行比服务器行矮、往右缩进到名字列。 */
export const CAP_MENU_TOOL_ROW_HEIGHT_PX = 34;
export const CAP_MENU_TOOL_ROW_CLASS = "pl-9";
export const CAP_MENU_ROW_OFF_FADE_CLASS = "opacity-50";
export const CAP_MENU_NAME_MONO_CLASS = "font-mono text-caption";
export const CAP_MENU_TOOL_NAME_CLASS =
  "min-w-0 max-w-[50%] shrink-0 truncate font-mono text-caption text-fg";
export const CAP_MENU_MORE_NAME_CLASS = "shrink-0 text-caption text-fg-muted";
export const CAP_MENU_MORE_ICON_CLASS = "opacity-70";
/** 名字里命中的字：选中色 + 500，不加粗到 700（v3）。 */
export const CAP_MENU_MARK_CLASS = "bg-transparent font-medium text-chat-selected-fg";
export const CAP_MENU_TAG_CLASS = "shrink-0 text-micro text-fg-subtle";
export const CAP_MENU_TAG_WARN_CLASS =
  "inline-flex shrink-0 items-center gap-1 text-micro text-warning";
export const CAP_MENU_TAG_INFO_CLASS = "shrink-0 text-micro text-chat-selected-fg";
export const CAP_MENU_LINK_CLASS =
  "shrink-0 rounded px-1.5 py-0.5 text-micro text-chat-selected-fg transition-colors hover:bg-chat-block";
export const CAP_MENU_EXPAND_CLASS =
  "inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-micro text-fg-subtle transition-colors hover:bg-chat-block hover:text-fg";
export const CAP_MENU_EXPAND_ICON_CLASS = "transition-transform duration-150";
export const CAP_MENU_EXPAND_ICON_OPEN_CLASS = "rotate-90";
export const CAP_MENU_SMALL_ICON_SIZE = 14;
export const CAP_MENU_TAG_ICON_SIZE = 12;
/** 插件行的图标：16px 圆。 */
export const CAP_MENU_PLUGIN_IMG_CLASS = "size-4 shrink-0 rounded-full object-cover";

/** 行内提示（模式拦截 / 组内空）。 */
export const CAP_MENU_NOTICE_CLASS =
  "flex min-h-10 shrink-0 items-center gap-2.5 rounded-chat-block bg-chat-block px-2.5 py-1.5 text-caption text-fg-muted";
export const CAP_MENU_NOTICE_ICON_CLASS = "shrink-0 text-fg-subtle";
export const CAP_MENU_NOTICE_LINK_CLASS = `ml-auto ${CAP_MENU_LINK_CLASS}`;

/** 大空状态（单个分类为空 / 过滤无果 / 什么都没装）。 */
export const CAP_MENU_EMPTY_CLASS =
  "flex shrink-0 flex-col items-center gap-2 px-2.5 py-6 text-center text-caption text-fg-muted";
export const CAP_MENU_EMPTY_ICON_CLASS =
  "inline-flex size-9 items-center justify-center rounded-chat-block bg-chat-block text-fg-subtle";
export const CAP_MENU_EMPTY_TITLE_CLASS = "text-fg";
export const CAP_MENU_EMPTY_GRID_CLASS = "mt-1 grid w-full grid-cols-4 gap-2";
export const CAP_MENU_EMPTY_CELL_CLASS =
  "flex flex-col items-center gap-1.5 rounded-chat-block bg-chat-block px-1.5 py-3";
export const CAP_MENU_EMPTY_CELL_ICON_CLASS =
  "inline-flex size-7 items-center justify-center rounded-chat-block bg-surface-overlay text-fg-subtle";
export const CAP_MENU_EMPTY_ICON_SIZE = 16;

/** 底栏：按键提示 + 「管理能力 ›」。键帽底边一道 1px 内阴影（border-strong），像实体键（稿第 1 节 .sfoot kbd）。 */
export const CAP_MENU_FOOT_CLASS =
  "mt-1.5 flex shrink-0 items-center gap-3 border-t border-chat-divider px-2.5 pt-1.5 text-micro text-fg-subtle";
export const CAP_MENU_KBD_CLASS =
  "mr-1 inline-block min-w-4 rounded bg-chat-block px-1 text-center font-sans text-micro text-fg-muted shadow-[inset_0_-1px_0_var(--border-strong)]";
export const CAP_MENU_FOOT_LINK_CLASS = "ml-auto text-chat-selected-fg hover:underline";
