/**
 * 一级页面（知识库 / 能力 / 任务 / 团队 / 远端控制）共用的顶部样式。
 *
 * 选中、悬停只靠底色提亮，不加描边；品牌色只留给每页唯一的主操作。
 */

/** 顶部一行：标题 · 徽标 ｜ 子页分段 ……… 次操作 · 主操作。 */
export const PAGE_HEADER_BAR_CLASS =
  "flex h-12 shrink-0 items-center gap-3 border-b border-line pl-6 pr-4";
export const PAGE_HEADER_TITLE_CLASS = "shrink-0 truncate text-subtitle font-semibold text-fg";
export const PAGE_HEADER_DIVIDER_CLASS = "h-4 w-px shrink-0 bg-line";
export const PAGE_HEADER_ACTIONS_CLASS = "ml-auto flex shrink-0 items-center gap-1.5";
/** 第二行：搜索、筛选、计数；页面没有这些时整行不出现。 */
export const PAGE_TOOLBAR_CLASS = "flex shrink-0 flex-wrap items-center gap-3 px-6 pt-3";
/** 页面内容区与顶部左右对齐。 */
export const PAGE_BODY_PADDING_CLASS = "px-6 py-4";
/**
 * 列表类页面的内容整体限宽居中：宽屏上右侧的列不会被甩到最右边（待办页用户 11-05 F4 定，
 * 对话定时页 11-23 跟齐）。
 */
export const PAGE_CONTENT_WIDTH_CLASS = "mx-auto w-full max-w-5xl";

/**
 * 顶栏「筛选」按钮与它的弹出层（待办页、对话定时页共用）。
 * 11-23 用户定：宽度跟内容走、最宽约 480px，窄窗口里不超出可用宽度；各段之间用分隔线隔开，
 * 标题单独一行，选项在下一行整块换行（见 `PageFilterChips` 的 panel 变体）。
 */
export const PAGE_FILTER_PANEL_CLASS =
  "w-max min-w-60 max-w-[min(30rem,var(--overlay-available-width,calc(100vw-2rem)))] divide-y divide-line overflow-y-auto rounded-lg border border-line bg-surface-elevated px-3 py-1 text-body text-fg shadow-xl [&>section]:py-2.5";
export const PAGE_FILTER_SECTION_TITLE_CLASS = "mb-1.5 text-caption font-medium text-fg-muted";
export const PAGE_FILTER_BUTTON_CLASS =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-caption text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg";
export const PAGE_FILTER_BUTTON_ACTIVE_CLASS = "bg-surface-active text-fg";
export const PAGE_FILTER_CLEAR_CLASS =
  "shrink-0 rounded-md px-2 py-1 text-caption text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg";
export const PAGE_FILTER_POPOVER_OFFSET = 6;
export const PAGE_FILTER_ICON_SIZE = 14;

export const PAGE_SEGMENTED_CLASS =
  "flex shrink-0 items-center gap-0.5 rounded-lg bg-surface-muted p-0.5";
export const PAGE_SEGMENT_BASE_CLASS =
  "flex h-7 items-center rounded-md px-3 text-caption transition-colors";
export const PAGE_SEGMENT_ACTIVE_CLASS = "bg-surface-active text-fg";
export const PAGE_SEGMENT_IDLE_CLASS = "text-fg-muted hover:text-fg";

export const PAGE_CHIPS_CLASS = "flex shrink-0 items-center gap-1";
export const PAGE_CHIP_BASE_CLASS =
  "flex h-6 shrink-0 items-center whitespace-nowrap rounded-full px-2.5 text-caption transition-colors";
export const PAGE_CHIP_ACTIVE_CLASS = "bg-surface-active text-fg";
export const PAGE_CHIP_IDLE_CLASS = "text-fg-muted hover:bg-surface-hover hover:text-fg";
/**
 * 筛选弹层里的 chip（11-23）：一行放不下时整个选项换到下一行，字不被挤成竖排；选中态用选中色并加粗。
 * 顶栏的横排 chip 仍用上面不换行的一套。
 */
export const PAGE_PANEL_CHIPS_CLASS = "flex flex-wrap items-center gap-1.5";
export const PAGE_PANEL_CHIP_ACTIVE_CLASS = "bg-chat-selected font-medium text-chat-selected-fg";
export const PAGE_PANEL_CHIP_IDLE_CLASS =
  "bg-surface-muted text-fg-muted hover:bg-surface-hover hover:text-fg";

export const PAGE_PRIMARY_BUTTON_CLASS =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-brand px-3 text-body font-medium text-on-accent transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50";
export const PAGE_ICON_BUTTON_CLASS =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50";

export const PAGE_SEARCH_CLASS = "relative w-60 shrink-0";
export const PAGE_SEARCH_ICON_CLASS =
  "pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle";
export const PAGE_SEARCH_INPUT_CLASS =
  "h-8 w-full rounded-lg bg-surface-muted pl-8 pr-2.5 text-body text-fg placeholder:text-fg-subtle outline-none transition-colors hover:bg-surface-hover focus:bg-surface-hover";

export const PAGE_BADGE_CLASS =
  "shrink-0 rounded-full bg-brand-soft px-2 py-0.5 text-micro text-brand";
export const PAGE_COUNT_CLASS = "ml-auto text-caption text-fg-subtle";

export const PAGE_HEADER_ICON_SIZE = 15;
export const PAGE_HEADER_SMALL_ICON_SIZE = 14;
