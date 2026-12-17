import { PPTX_HISTORY_DIRECTION, type PptxHistoryDirection } from "./pptxHistoryStore";

/** 快捷键字母（配合 Ctrl / Cmd）：Z 撤销，Shift+Z 或 Y 重做。 */
const UNDO_KEY = "z";
const REDO_KEY = "y";
/** 浏览器原生撤销 / 重做（右键菜单、编辑菜单等）发出的 beforeinput 类型。 */
const NATIVE_UNDO_INPUT = "historyUndo";
const NATIVE_REDO_INPUT = "historyRedo";
/** 自己没有文字可撤的 input（工具栏的取色器等）：焦点停在上面时照样走统一撤销栈。 */
const NON_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  "color",
  "checkbox",
  "radio",
  "range",
  "button",
  "submit",
  "reset",
  "file",
]);

/** 批注输入框这类普通文字输入保留各自的原生撤销，不并进幻灯片的撤销栈。 */
function keepsNativeUndo(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && !NON_TEXT_INPUT_TYPES.has(target.type);
}

type ShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "isComposing" | "target"
>;

/** 键盘事件 → 撤销 / 重做；不是这两个快捷键（或焦点在普通输入框、输入法组字中）返回 null。 */
export function pptxHistoryShortcutOf(event: ShortcutEvent): PptxHistoryDirection | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) return null;
  if (keepsNativeUndo(event.target)) return null;
  const key = event.key.toLowerCase();
  if (key === UNDO_KEY)
    return event.shiftKey ? PPTX_HISTORY_DIRECTION.REDO : PPTX_HISTORY_DIRECTION.UNDO;
  if (key === REDO_KEY && !event.shiftKey) return PPTX_HISTORY_DIRECTION.REDO;
  return null;
}

/** 原生撤销 / 重做的 beforeinput → 方向；可编辑文字里的这类输入要拦下，改走统一撤销栈。 */
export function pptxHistoryInputOf(
  event: Pick<InputEvent, "inputType" | "target">,
): PptxHistoryDirection | null {
  if (keepsNativeUndo(event.target)) return null;
  if (event.inputType === NATIVE_UNDO_INPUT) return PPTX_HISTORY_DIRECTION.UNDO;
  if (event.inputType === NATIVE_REDO_INPUT) return PPTX_HISTORY_DIRECTION.REDO;
  return null;
}
