/** PPT 编辑器右键菜单的常量。 */

/** `MouseEvent.button` 的右键。 */
export const SECONDARY_BUTTON = 2;

/** 可就地编辑的文字（`PptxParagraphRow` 的段落节点）。 */
export const PPTX_EDITABLE_TEXT_SELECTOR = '[contenteditable="true"]';

/** 菜单弹在哪类东西上。 */
export const PPTX_MENU_TARGET = {
  /** 画布上的对象（单选或多选）。 */
  OBJECTS: "objects",
  /** 正在打字的文字。 */
  TEXT: "text",
  /** 画布空白处或画布外的灰色区域。 */
  BLANK: "blank",
  /** 左侧缩略图。 */
  THUMB: "thumb",
} as const;

export const PPTX_CONTEXT_MENU_TEST_ID = "pptx-context-menu";

/** 菜单项上显示的快捷键（`editShortcut` 会补上 Ctrl / ⌘）。 */
export const PPTX_MENU_SHORTCUT_KEY = {
  COPY: "C",
  SELECT_ALL: "A",
  UNDO: "Z",
  REDO: "Y",
} as const;

/** 「取消选择」旁边显示的按键。 */
export const PPTX_MENU_ESCAPE_LABEL = "Esc";
