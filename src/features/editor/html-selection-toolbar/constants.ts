/** HTML 预览选区浮条的常量。 */

/** 选中文字最多取多少字（与脚本页 bridge.js 上报的上限一致）。 */
export const HTML_SELECTION_TEXT_MAX_CHARS = 4000;

/** 浮条按钮图标尺寸（与 Office / Markdown 浮条一致）。 */
export const HTML_SELECTION_ICON_SIZE = 14;

/** 在 iframe 里改选区的按键：松开后重新读一次选区。 */
export const HTML_SELECTION_KEYS: ReadonlySet<string> = new Set([
  "Shift",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/** `PointerEvent.button` 的主键（左键）。 */
export const HTML_SELECTION_PRIMARY_BUTTON = 0;

/** `Node.ELEMENT_NODE`：iframe 里的节点跨 realm，不能用 instanceof 判断。 */
export const ELEMENT_NODE_TYPE = 1;

export const HTML_SELECTION_TEST_ID = {
  BAR: "html-selection-toolbar",
  COPY: "html-selection-copy",
  QUOTE: "html-selection-quote",
  COMMENT: "html-selection-comment",
  COMMENT_NEW_CHAT: "html-selection-comment-new-chat",
} as const;
