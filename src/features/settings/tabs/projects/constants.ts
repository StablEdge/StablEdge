/**
 * 设置 › 项目 / 已归档对话的视觉 token（设计稿 §3.2，`html/03-archive-and-settings.html`）。
 * 列表是一块嵌套雾底（inset），行间细线；已归档的行名称降一档颜色，带红色「已归档」小签。
 */

/** 名称 / 路径 / 对话数 / 最近使用 / ⋯ 五列。 */
export const PROJECT_GRID_CLASS =
  "grid grid-cols-[minmax(0,1.25fr)_minmax(0,1.6fr)_3.5rem_5.75rem_2rem] items-center gap-3 pl-3.5 pr-2";

/** 已归档对话：标题 / 所属项目 / 归档时间 / ⋯ 四列。 */
export const ARCHIVED_THREAD_GRID_CLASS =
  "grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_5.75rem_2rem] items-center gap-3 pl-3.5 pr-2";

export const PROJECT_LIST_CLASS = "overflow-hidden rounded-chat-block bg-chat-inset";

export const PROJECT_HEAD_CLASS =
  "h-[1.875rem] border-b border-chat-divider text-micro text-fg-subtle";

export const PROJECT_SECTION_CLASS =
  "flex items-center gap-1.5 px-3.5 pb-1 pt-2.5 text-micro text-fg-subtle";

/** 第一行不画上边线（紧跟小节标题），其余行之间一条细线。 */
export const PROJECT_ROW_CLASS =
  "group relative min-h-[2.875rem] border-t border-chat-divider text-body transition-colors first:border-t-0 hover:bg-chat-hover data-[menu-open=true]:bg-chat-hover";

export const PROJECT_ROW_ICON_CLASS = "flex shrink-0 text-fg-muted";

export const PROJECT_PATH_CLASS = "truncate font-mono text-micro text-fg-muted";

export const PROJECT_NUM_CLASS = "text-right text-caption tabular-nums text-fg-secondary";

export const PROJECT_WHEN_CLASS = "text-right text-caption text-fg-muted";

/** 行尾 ⋯：悬停、菜单打开或键盘聚焦时才显示。 */
export const PROJECT_MORE_BUTTON_CLASS =
  "flex h-[1.625rem] w-[1.625rem] items-center justify-center rounded-md text-fg-subtle opacity-0 transition-opacity hover:bg-chat-block hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus group-hover:opacity-100 group-data-[menu-open=true]:opacity-100";

/** 红色「已归档」小签：danger-soft 底、danger 字、3px 圆角、micro 字号。 */
export const ARCHIVED_TAG_CLASS =
  "shrink-0 rounded-chat-tag bg-danger-soft px-1.5 text-micro leading-[1.125rem] text-danger";

/** 类型小签（SSH / 联调组）。 */
export const KIND_TAG_CLASS =
  "shrink-0 rounded-chat-tag bg-chat-block px-1 text-micro leading-4 text-fg-subtle";

export const PROJECT_SUBTEXT_CLASS = "block text-micro text-fg-subtle";

export const PROJECT_EMPTY_CLASS = "px-7 py-7 text-center text-caption text-fg-subtle";

export const PROJECT_TOOLS_CLASS = "mb-2.5 flex items-center gap-2";

export const PROJECT_SEARCH_WRAP_CLASS =
  "flex h-[1.875rem] min-w-0 flex-1 items-center gap-2 rounded-chat-control bg-chat-inset px-2.5 text-fg-subtle focus-within:bg-chat-field-focus";

export const PROJECT_SEARCH_INPUT_CLASS =
  "min-w-0 flex-1 bg-transparent text-caption text-fg outline-none placeholder:text-fg-subtle [&::-webkit-search-cancel-button]:hidden";

/** 分段筛选：inset 底，选中项抬成雾块底 + 浮层阴影。 */
export const FILTER_GROUP_CLASS = "flex shrink-0 gap-0.5 rounded-chat-control bg-chat-inset p-0.5";

export const FILTER_OPTION_CLASS =
  "flex h-[1.625rem] items-center gap-1 rounded-chat-tag px-2.5 text-caption transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus";

export const FILTER_OPTION_ON_CLASS = "bg-chat-block font-medium text-fg shadow-sm";

export const FILTER_OPTION_OFF_CLASS = "text-fg-muted hover:text-fg-secondary";

export const FILTER_COUNT_CLASS = "text-micro text-fg-subtle";

export const SEARCH_ICON_SIZE = 14;
export const ROW_ICON_SIZE = 16;
export const MENU_ICON_SIZE = 14;

/** ⋯ 菜单贴在按钮下沿。 */
export const MORE_MENU_OFFSET_Y = 2;

/** 设置页自己发的轻提示（删除、彻底删除、恢复对话等）在共用 UndoToast 上的 testId。 */
export const PROJECTS_TOAST_TEST_ID = "projects-toast";
