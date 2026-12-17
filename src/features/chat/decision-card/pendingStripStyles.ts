/**
 * 输入框上方「N 件待确认」提醒条（统一卡片方案 §6，用户 11-17 选 A 中性细条）的样式。
 * 底色与卡片同为雾块底，颜色只出现在左侧的「待确认」状态标签上；不再用 warning 黄底黄字黄框。
 */
/** 展开时占满一行：状态标签 · 当前卡 · 位置 · 上一条 · 下一条 · 折叠箭头。 */
export const DECISION_STRIP_CLASS =
  "flex w-full min-w-0 items-center gap-2 rounded-chat-block bg-chat-block py-1 pl-3 pr-1 text-caption";
/** 中间「标题 · 摘要」：可点，点了定位到当前这张卡。 */
export const DECISION_STRIP_CURRENT_CLASS =
  "min-w-0 flex-1 truncate text-left text-caption focus:outline-none focus-visible:underline";
export const DECISION_STRIP_TITLE_CLASS = "font-medium text-fg";
export const DECISION_STRIP_SUMMARY_CLASS = "text-fg-subtle";
/** 收起后只剩状态标签，中间留空把折叠箭头推到最右。 */
export const DECISION_STRIP_SPACER_CLASS = "flex-1";
export const DECISION_STRIP_POSITION_CLASS =
  "shrink-0 whitespace-nowrap text-caption tabular-nums text-fg-subtle";
/** 上一条 / 下一条 / 查看：与雾块弱按钮同色，压到 24px 高以免把细条撑高。 */
export const DECISION_STRIP_BUTTON_CLASS =
  "inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-chat-control px-2 text-caption font-medium text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg-secondary";
export const DECISION_STRIP_TOGGLE_CLASS =
  "grid size-6 shrink-0 place-items-center rounded-chat-control text-fg-subtle transition-colors hover:bg-chat-hover hover:text-fg-secondary";
export const DECISION_STRIP_ICON_SIZE = 14;
