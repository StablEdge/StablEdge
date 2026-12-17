/** 助手轮「执行过程」大折叠与轮内各段的样式常量。 */

/** 大折叠的外框：与正文同列，不加底色，只靠标题行区分。 */
export const TURN_FOLD_CLASS = "text-body text-fg-secondary";
export const TURN_FOLD_TRIGGER_CLASS =
  "flex w-fit items-center gap-1.5 rounded py-0.5 text-left transition-colors hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
export const TURN_FOLD_CHEVRON_CLASS = "transition-transform duration-200";
export const TURN_FOLD_CHEVRON_OPEN_CLASS = "rotate-90";
/** 展开后的过程内容：沿用正文的段间距，左侧竖线标明它属于折叠。 */
export const TURN_FOLD_BODY_CLASS =
  "mt-2 space-y-2 border-l border-chat-divider pl-3 text-body text-fg";
export const TURN_FOLD_ICON_SIZE = 16;

/** 流式中新出现的段落淡入；`empty:hidden` 让渲染为空的段不占段间距。 */
export const PART_ENTER_CLASS = "sd-part-enter";
export const PART_WRAPPER_CLASS = "empty:hidden";
/** 同一次渲染新到的段超过这个数（回放 / 补齐）就不淡入。 */
export const PART_ENTER_BURST_MAX = 3;
