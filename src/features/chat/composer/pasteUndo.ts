/**
 * 让每一次粘贴都成为浏览器撤销栈里独立的一步（0070）。
 *
 * 输入框的粘贴全部 `preventDefault` 后自己插入，原来有两类问题：
 * - 纯文本走 `execCommand("insertText")`。Blink 把它当作「打字」，会并进还开着的连续输入
 *   （`TypingCommand`），粘贴前刚打的字和粘贴内容成了同一步，Ctrl+Z 一起撤掉；粘贴后接着打的字
 *   也会并进来。插入前后各重设一次选区即可把这次粘贴隔成单独一步（{@link sealUndoStep}）。
 * - chip（大段文本转成的 txt 附件、截图、链接、Office / 代码引用、本应用复制的内容）走
 *   `Range.insertNode`，根本不进撤销栈：Ctrl+Z 撤不掉 chip，反而撤掉粘贴之前的输入。这里改用
 *   一条 `insertHTML` 命令插入（与选中文字拖动换位同一做法，见 `textDropCommit`），撤销即移除 chip、
 *   恢复被替换的选区；附件按编辑区里仍在的 chip 计（`liveAttachedFiles`），撤掉的不会发出。
 *
 * execCommand 不可用（测试环境）或找不到插入位置时退回直接改 DOM，行为与原来一致。
 *
 * 异步的文件粘贴（Q-286-11）：Host 读路径、落盘都在 await 之后，回来时选区可能已变。粘贴事件里先用
 * {@link capturePasteTarget} 记下选区，落盘后用 {@link pasteChipsAtRange} 一步替换它——曾经走 `Range.deleteContents`，
 * 全选的原文被删却不进撤销栈，Ctrl+Z 撤不回来。
 */
import {
  caretRange,
  insertChipAtCaret,
  insertNodesAtCaret,
} from "../../../components/Chat/chatInput/caretInsert";
import { runEditCommand, selectRange } from "./textOffsets";

/** 粘贴事件里（await 之前）记下的插入位置。Range 是活的，期间编辑区再变也会跟着校正。 */
export function capturePasteTarget(el: HTMLElement | null): Range | null {
  return el ? (caretRange(el)?.cloneRange() ?? null) : null;
}

function rangeWithin(el: HTMLElement, range: Range): boolean {
  return el.contains(range.startContainer) && el.contains(range.endContainer);
}

const INSERT_TEXT = "insertText";
const INSERT_HTML = "insertHTML";
/** insertHTML 按标记重建节点：插入前打上一次性的记号，插入后据此找回编辑区里那份 chip。 */
const PASTE_MARK_ATTR = "data-paste-mark";
let markSeq = 0;

/**
 * 把当前选区原样重设一遍。Blink 经 Selection API 改选区时会结束仍开着的连续输入，
 * 之后的编辑命令自成一步撤销，而不是并进前面打的字。
 */
export function sealUndoStep(): void {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0).cloneRange();
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 以单独一步撤销插入纯文本；execCommand 不可用时返回 false。 */
export function insertTextAsUndoStep(text: string): boolean {
  sealUndoStep();
  const done = runEditCommand(INSERT_TEXT, text);
  if (done) sealUndoStep();
  return done;
}

/**
 * 以单独一步撤销插入一段 HTML：替换 `at`（仍在编辑区里时），否则替换当前插入位置。
 * 没有位置或命令不可用时返回 false（选区已落到该位置，调用方退回直接插入仍插在这里）。
 */
function insertHtmlAsUndoStep(el: HTMLElement, html: string, at?: Range | null): boolean {
  const range = at && rangeWithin(el, at) ? at : caretRange(el);
  if (!range) return false;
  if (document.activeElement !== el) el.focus({ preventScroll: true });
  // 选区落到插入位置；重设选区本身也结束了之前的连续输入。
  selectRange(range);
  const done = runEditCommand(INSERT_HTML, html);
  if (done) sealUndoStep();
  return done;
}

/** 粘贴一组节点（本应用复制出的 chip 与文字）：进撤销栈，不行时退回直接插入。 */
export function pasteNodesAtCaret(el: HTMLElement, nodes: Node[]): void {
  if (nodes.length === 0) return;
  const holder = document.createElement("div");
  holder.append(...nodes);
  if (insertHtmlAsUndoStep(el, holder.innerHTML)) return;
  insertNodesAtCaret(el, Array.from(holder.childNodes));
}

/**
 * 粘贴一个 chip（后面补一个空格，与 `insertChipAtCaret` 一致）：进撤销栈，不行时退回直接插入。
 * 返回编辑区里实际的 chip 元素——insertHTML 插进去的是按标记重建的新节点，不是传入的 `chip`。
 * 撤销 / 重做移除与放回的是同一个节点，落盘后改它的属性在重做后依然有效。
 */
export function pasteChipAtCaret(el: HTMLElement, chip: Element): Element {
  return pasteChipsAtRange(el, [chip])[0] ?? chip;
}

/**
 * 同 {@link pasteChipAtCaret}，一组 chip 合成一步撤销，替换 `at`（粘贴时记下的选区）；`at` 为空或已不在
 * 编辑区里时用当前插入位置。返回编辑区里实际的 chip，顺序同传入。
 */
export function pasteChipsAtRange(el: HTMLElement, chips: Element[], at?: Range | null): Element[] {
  if (chips.length === 0) return [];
  const marks = chips.map((chip) => {
    const mark = `p${++markSeq}`;
    chip.setAttribute(PASTE_MARK_ATTR, mark);
    return mark;
  });
  const html = chips.map((chip) => `${chip.outerHTML} `).join("");
  chips.forEach((chip) => chip.removeAttribute(PASTE_MARK_ATTR));
  if (insertHtmlAsUndoStep(el, html, at)) {
    // 已经插进去了：找不到记号也不能再插一次，交回传入的节点（调用方可再按 id 查找）。
    return chips.map((chip, index) => {
      const live = el.querySelector(`[${PASTE_MARK_ATTR}="${marks[index]}"]`);
      live?.removeAttribute(PASTE_MARK_ATTR);
      return live ?? chip;
    });
  }
  for (const chip of chips) insertChipAtCaret(el, chip);
  return chips;
}
