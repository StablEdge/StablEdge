/**
 * 定时确认卡、停靠条泡泡行的样式与尺寸（设计稿 schedule-card-slim 修后版）。
 * constants.ts 已到常量文件行数上限，界面样式另放这里。
 */

/** 卡里的小图标（时间行、控件行、提示）。 */
export const SCHEDULE_CARD_ICON_SIZE = 13;
export const SCHEDULE_SELECT_ICON_SIZE = 12;
/** 下拉菜单离触发按钮的间距。 */
export const SCHEDULE_SELECT_OFFSET = 4;
/** 悬停浮层的离开延迟（秒）：鼠标从触发处移到浮层要经过箭头间隙。 */
export const SCHEDULE_TIP_LEAVE_DELAY_S = 0.2;

/** 时间行：缩进对齐卡头图标后的标题。 */
export const SCHEDULE_WHEN_ROW_CLASS =
  "flex flex-wrap items-center gap-1.5 pb-0.5 pl-[2.375rem] pr-4 text-caption tabular-nums text-fg-secondary";
/** 时间行里可悬停的时间：虚下划线提示「这里能看更多」。 */
export const SCHEDULE_WHEN_MAIN_CLASS =
  "cursor-default border-b border-dotted border-transparent hover:border-fg-subtle focus-visible:border-fg-subtle focus-visible:outline-none";
export const SCHEDULE_WHEN_SEP_CLASS = "text-fg-subtle";
/** 高频小标签「每天约 144 次」。 */
export const SCHEDULE_FREQUENCY_TAG_CLASS =
  "inline-flex items-center rounded-chat-tag bg-warning-soft px-1.5 text-micro text-warning";

/** 要做的事：内衬底、默认三行截断。 */
export const SCHEDULE_PROMPT_CLASS =
  "mx-4 mt-2.5 rounded-chat-control bg-chat-inset px-2.5 py-2 text-caption text-fg";
export const SCHEDULE_PROMPT_TEXT_CLASS = "whitespace-pre-wrap break-words";
export const SCHEDULE_PROMPT_CLAMP_CLASS = "line-clamp-3";
export const SCHEDULE_PROMPT_MORE_CLASS =
  "mt-0.5 inline-flex items-center gap-0.5 text-micro text-fg-subtle hover:text-fg-secondary";
/** 超过这么多行或这么多字才给「展开全文」。 */
export const SCHEDULE_PROMPT_CLAMP_LINES = 3;
export const SCHEDULE_PROMPT_CLAMP_CHARS = 160;

/** 控件行：去处、权限两个紧凑下拉，硬例外提示靠右。 */
export const SCHEDULE_CTRL_ROW_CLASS = "flex flex-wrap items-center gap-1.5 px-4 pb-3 pt-2.5";
export const SCHEDULE_SELECT_CLASS =
  "inline-flex h-[1.625rem] max-w-full items-center gap-1 rounded-chat-control border border-line px-1.5 text-caption text-fg-secondary transition-colors";
export const SCHEDULE_SELECT_MENU_CLASS = "w-56 max-w-[var(--overlay-available-width)]";
export const SCHEDULE_SUGGESTED_TAG_CLASS =
  "shrink-0 rounded-chat-tag bg-chat-block px-1.5 text-micro font-normal text-brand";
/** 「ⓘ 部分操作需你回来处理」：弱化，悬停转信息色。 */
export const SCHEDULE_HINT_CLASS =
  "ml-auto inline-flex h-[1.625rem] items-center gap-1 rounded-chat-tag px-1.5 text-micro text-fg-subtle transition-colors hover:bg-info-soft hover:text-info focus-visible:bg-info-soft focus-visible:text-info focus-visible:outline-none";

/** 悬停浮层：键值两列（「时间」「距现在」「时区」）。 */
export const SCHEDULE_TIP_CLASS = "grid max-w-72 gap-1 text-caption text-fg-secondary";
export const SCHEDULE_TIP_ROW_CLASS = "grid grid-cols-[auto_1fr] gap-x-3 tabular-nums";
export const SCHEDULE_TIP_KEY_CLASS = "text-fg-subtle";
export const SCHEDULE_TIP_LIST_CLASS = "list-disc pl-4";
