/** 多选选中项：主色浅底（颜色规范「选中项」），不加线框。 */
export const SELECTION_SELECTED_CLASS = "bg-chat-selected text-chat-selected-fg";

/** 取消多选的按键。 */
export const SELECTION_CLEAR_KEY = "Escape";

/**
 * 点在这些元素上不算「空白处」：可交互元素。使用方再把自己的列表项选择器拼上。
 */
export const SELECTION_INTERACTIVE_SELECTOR =
  'button, [role="button"], a, input, textarea, select, [contenteditable="true"]';
