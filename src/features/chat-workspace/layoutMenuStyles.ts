/** 顶部栏布局下拉的行、分区标题、分隔线样式；「对话布局」分区与其它分区共用。 */
export const LAYOUT_MENU_ROW_CLASS =
  "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-body hover:bg-surface-hover";
export const LAYOUT_MENU_SECTION_CLASS = "px-2 py-1 text-caption text-fg-muted";
export const LAYOUT_MENU_DIVIDER_CLASS = "my-1 border-t border-border";
export const LAYOUT_MENU_ICON_SIZE = 14;
export const LAYOUT_MENU_CHECK_ICON_SIZE = 13;
/**
 * 布局下拉面板宽度（px，不随全局字号缩放）：调字号时浮窗不跟着变宽变窄。按最大档（5xl）的
 * 文字量一次留够：「对话布局」一排四个等分选项，13 种语言在 md 与 5xl 下都不换行、不截断
 * （实测最宽 ru-RU 5xl 约需 388px）。其它分区的行本来就单行截断，加宽不影响。
 * 写成内联 style 而不是 `w-[400px]`：数值是测量结论，测试和测量脚本直接引用这一个常量。
 */
export const LAYOUT_MENU_PANEL_WIDTH_PX = 400;
export const LAYOUT_MENU_PANEL_STYLE = { width: LAYOUT_MENU_PANEL_WIDTH_PX } as const;

/**
 * 「对话布局」分区里每一项：小标题 + 控件，左右与菜单行对齐。
 * 分段选项等分一排，一律不换行：放不下就截断（按钮 title 显示全文）。
 */
export const CHAT_LAYOUT_FIELD_CLASS = "px-2 pb-1.5";
export const CHAT_LAYOUT_FIELD_LABEL_CLASS = "pb-1 text-micro text-fg-subtle";
export const CHAT_LAYOUT_CHOICE_GROUP_CLASS =
  "flex flex-wrap gap-0.5 rounded-md bg-surface-hover p-0.5";
export const CHAT_LAYOUT_CHOICE_CLASS =
  "h-6 min-w-0 flex-1 truncate whitespace-nowrap rounded px-1.5 text-caption text-fg-muted transition-[background-color,color] duration-200 hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
export const CHAT_LAYOUT_CHOICE_ACTIVE_CLASS = "bg-surface text-fg shadow-sm";
/** 字号拖动条下方的当前档文字。 */
export const CHAT_LAYOUT_SLIDER_VALUE_CLASS =
  "min-w-0 truncate whitespace-nowrap pt-0.5 text-center text-micro text-fg-muted";
