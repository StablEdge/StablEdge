import { DOCX_HISTORY_DIRECTION, type DocxHistoryDirection } from "./docxHistoryStore";

/** 快捷键字母（配合 Ctrl / Cmd）：Z 撤销，Shift+Z 或 Y 重做。 */
const UNDO_KEY = "z";
const REDO_KEY = "y";
/** 浏览器原生撤销 / 重做（右键菜单、编辑菜单等）发出的 beforeinput 类型。 */
const NATIVE_UNDO_INPUT = "historyUndo";
const NATIVE_REDO_INPUT = "historyRedo";

/** 批注输入框、修订人输入框保留各自的原生撤销，不并进文档的撤销栈。 */
function isNativeTextField(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

type ShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "isComposing" | "target"
>;

/** 键盘事件 → 撤销 / 重做；不是这两个快捷键（或焦点在普通输入框、输入法组字中）返回 null。 */
export function historyShortcutOf(event: ShortcutEvent): DocxHistoryDirection | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) return null;
  if (isNativeTextField(event.target)) return null;
  const key = event.key.toLowerCase();
  if (key === UNDO_KEY)
    return event.shiftKey ? DOCX_HISTORY_DIRECTION.REDO : DOCX_HISTORY_DIRECTION.UNDO;
  if (key === REDO_KEY && !event.shiftKey) return DOCX_HISTORY_DIRECTION.REDO;
  return null;
}

/** 原生撤销 / 重做的 beforeinput → 方向；可编辑段落里的这类输入要拦下，改走统一撤销栈。 */
export function historyInputOf(
  event: Pick<InputEvent, "inputType" | "target">,
): DocxHistoryDirection | null {
  if (isNativeTextField(event.target)) return null;
  if (event.inputType === NATIVE_UNDO_INPUT) return DOCX_HISTORY_DIRECTION.UNDO;
  if (event.inputType === NATIVE_REDO_INPUT) return DOCX_HISTORY_DIRECTION.REDO;
  return null;
}
