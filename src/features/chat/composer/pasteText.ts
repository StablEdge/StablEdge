/**
 * 输入框粘贴纯文本的唯一出口：Ctrl+V、Ctrl/⌘+Shift+V、右键菜单「粘贴」都走 {@link insertPastedText}。
 *
 * 阈值以下交给原生 `insertText`（保留撤销栈与浏览器的换行处理），前后隔开连续输入，
 * 粘贴自成一步撤销，见 `pasteUndo`。超过阈值时不能再用它：
 * Blink 的 `TypingCommand::InsertTextInternal` 按 `\n` 切开，每行各跑一次插文本和插段落，
 * 上千行就是上千个同步编辑命令，整页卡死几十秒。超长文本交给调用方存成附件；
 * 调用方不支持（或存附件失败）时一次性插入单个文本节点——`pre-wrap` 下 `\n` 照常换行。
 */
import { insertNodesAtCaret } from "../../../components/Chat/chatInput/caretInsert";
import { countChars, LONG_TEXT_THRESHOLD } from "../../../stores/chatActions/longTextOffload";
import { stripNul } from "../../../shared/format/nulChar";
import { LARGE_PASTE_LINE_THRESHOLD } from "./constants";
import { insertTextAsUndoStep } from "./pasteUndo";

const NEWLINE = "\n";

export type PastedTextOutcome = "none" | "native" | "large";

/** 超过字符数或行数阈值的粘贴文本按「大段文本」处理。 */
export function isLargePasteText(text: string): boolean {
  // `length` 是 UTF-16 码元数，不超过阈值时字符数必然也不超过，省掉一次 Array.from。
  if (text.length > LONG_TEXT_THRESHOLD && countChars(text) > LONG_TEXT_THRESHOLD) return true;
  let lines = 1;
  for (let at = text.indexOf(NEWLINE); at !== -1; at = text.indexOf(NEWLINE, at + 1)) {
    lines += 1;
    if (lines > LARGE_PASTE_LINE_THRESHOLD) return true;
  }
  return false;
}

/** 一次性插入单个文本节点，不经过原生编辑命令。 */
export function insertPlainTextNode(el: HTMLElement, text: string): void {
  insertNodesAtCaret(el, [document.createTextNode(text)]);
}

/**
 * 在输入框光标处粘贴纯文本。超长时交给 `onLarge`（存附件），没有 `onLarge` 就插单个文本节点；
 * 后者不会触发 input 事件，由调用方负责同步状态。NUL 不进输入框，免得留下看不见的字符。
 */
export function insertPastedText(
  el: HTMLElement | null,
  pasted: string,
  onLarge?: (text: string) => void,
): PastedTextOutcome {
  const text = stripNul(pasted);
  if (!text) return "none";
  if (!isLargePasteText(text)) {
    insertTextAsUndoStep(text);
    return "native";
  }
  if (onLarge) onLarge(text);
  else if (el) insertPlainTextNode(el, text);
  return "large";
}
